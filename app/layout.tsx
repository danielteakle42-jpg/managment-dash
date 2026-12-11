import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import "./creator-refresh.css";
import "./creator-simplify.css";
import "./creator-tool-pages.css";
import "./admin-simplify.css";
import "./manager-admin-navigation.css";
import "./role-experience.css";
import "./leaderboard-upgrade.css";
import "./platinum-brand.css";
import RoleExperience from "./role-experience";
import LeaderboardEnhancements from "./leaderboard-enhancements";
import RoleViewSync from "./role-view-sync";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Platinum Pulse | Creator Hub",
  description: "Creator performance, leaderboards, incentives and campaigns for Platinum Pulse Network.",
  manifest: "/manifest.webmanifest",
  themeColor: "#020914",
  appleWebApp: { capable: true, title: "Creator Hub", statusBarStyle: "black-translucent" },
  icons: {
    icon: [{ url: "/platinum-panther-logo.webp", sizes: "160x160", type: "image/webp" }],
    shortcut: "/platinum-panther-logo.webp",
    apple: "/platinum-panther-logo.webp",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased role-nav-pending`}
      >
        {children}
        <RoleExperience />
        <LeaderboardEnhancements />
        <RoleViewSync />
      </body>
    </html>
  );
}
