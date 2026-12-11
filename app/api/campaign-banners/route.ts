import {NextResponse} from 'next/server';
import {serverClient,staffFromRequest} from '../_server';
export const runtime='nodejs';
export async function GET(){try{const db=serverClient();const {data,error}=await db.from('campaign_banners').select('*').eq('active',true).order('created_at',{ascending:false});if(error)throw error;return NextResponse.json({banners:data||[]});}catch(e){return NextResponse.json({banners:[],error:e instanceof Error?e.message:'Could not load banners.'},{status:500})}}
export async function POST(request: Request) {
  const staff = await staffFromRequest(request);
  if (!staff || !['admin', 'manager'].includes(staff.role)) return NextResponse.json({error:'Manager or Owner access required.'}, {status:403});
  const db = serverClient();
  const bucket = db.storage.from('campaign-banners');
  const uploaded: string[] = [];
  try {
    const form = await request.formData();
    const formats = ['vertical', 'horizontal'] as const;
    const entries = formats.flatMap(format => {
      const file = form.get(format);
      return file instanceof File ? [{format, file}] : [];
    });
    const legacy = form.get('file');
    const files = entries.length ? entries : legacy instanceof File ? [{format:'poster', file:legacy}] : [];
    if (!files.length || files.some(({file}) => !file.size || file.size > 8*1024*1024 || !['image/png','image/jpeg','image/webp'].includes(file.type))) {
      return NextResponse.json({error:'Choose a PNG, JPEG or WebP image up to 8 MB per slot.'}, {status:400});
    }
    const artwork: Record<string,{url:string;path:string}> = {};
    for (const {format,file} of files) {
      const path = crypto.randomUUID() + '.' + file.type.split('/')[1];
      const {error} = await bucket.upload(path, Buffer.from(await file.arrayBuffer()), {contentType:file.type});
      if (error) throw error;
      uploaded.push(path);
      artwork[format] = {path, url:bucket.getPublicUrl(path).data.publicUrl};
    }
    const primary = artwork[files[0].format];
    const title = String(form.get('title') || '').trim() || files[0].file.name.replace(/\.[^.]+$/, '');
    const {data,error} = await db.from('campaign_banners').insert({title, image_url:primary.url,
      storage_path:primary.path, artwork:entries.length ? artwork : null, active:true}).select().single();
    if (error) throw error;
    return NextResponse.json({ok:true,banner:data});
  } catch {
    if (uploaded.length) await bucket.remove(uploaded);
    return NextResponse.json({error:'Upload failed. Please try again.'}, {status:500});
  }
}
export async function DELETE(request: Request) {
  const staff = await staffFromRequest(request);
  if (!staff || !['admin','manager'].includes(staff.role)) return NextResponse.json({error:'Manager or Owner access required.'},{status:403});
  const {id} = await request.json();
  const db = serverClient();
  const {data,error} = await db.from('campaign_banners').delete().eq('id',id).select('storage_path, artwork').maybeSingle();
  if (error) return NextResponse.json({error:'Could not remove campaign.'},{status:500});
  if (data) {
    const paths = [data.storage_path, data.artwork?.vertical?.path, data.artwork?.horizontal?.path].filter(Boolean);
    await db.storage.from('campaign-banners').remove([...new Set<string>(paths)]);
  }
  return NextResponse.json({ok:true});
}
