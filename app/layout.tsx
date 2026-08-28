import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "FDE助手",
    template: "%s · FDE助手",
  },
  description: "把一个模糊想法整理成可验证、可设计、可开发的项目落地包。",
  openGraph: {
    type: "website",
    title: "FDE助手",
    description: "把一个模糊想法整理成可验证、可设计、可开发的项目落地包。",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "FDE助手" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "FDE助手",
    description: "把一个模糊想法整理成可验证、可设计、可开发的项目落地包。",
    images: ["/og.png"],
  },
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
