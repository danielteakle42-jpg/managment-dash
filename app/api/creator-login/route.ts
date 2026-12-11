import { NextResponse } from "next/server";
import { cleanUsername } from "../../shared";
import { serverClient } from "../_server";
import { cookieName, currentCreator, issueSession, lifetime } from "./session";

const denied = () => NextResponse.json({error: "That TikTok username is not an active agency creator."}, {status: 401});

// Creator access is username-only by agency request. Owner and managers keep their
// separate authenticated login flows. Never issue sessions for deleted creators.
export async function POST(request: Request) {
  let body: unknown;
  try { body = await request.json(); }
  catch { return denied(); }
  const username = (body as {username?: unknown})?.username;
  if (typeof username !== "string" || username.length > 100) return denied();
  const name = cleanUsername(username);
  if (!name || !/^[a-zA-Z0-9._]{1,30}$/.test(name)) return denied();

  try {
    const {data, error} = await serverClient().from("creator_metrics")
      .select("username")
      .eq("username", name)
      .maybeSingle();
    if (error) return NextResponse.json({error: "Creator sign-in is temporarily unavailable."}, {status: 503});
    if (!data?.username) return denied();

    const response = NextResponse.json({username: data.username});
    response.cookies.set(cookieName, issueSession(data.username), {
      httpOnly: true, secure: process.env.NODE_ENV === "production",
      sameSite: "lax", path: "/", maxAge: lifetime
    });
    return response;
  } catch {
    return NextResponse.json({error: "Creator sign-in is temporarily unavailable."}, {status: 503});
  }
}

export async function GET() {
  const username = await currentCreator();
  return username ? NextResponse.json({username}, {headers: {"Cache-Control": "no-store"}}) : denied();
}

export async function DELETE() {
  const response = NextResponse.json({ok: true});
  response.cookies.delete(cookieName);
  return response;
}
