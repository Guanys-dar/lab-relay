import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "算力搭子 · Lab Relay",
  description: "实验室算力互助：发布可复现实验，找到有空闲 GPU 的搭子，共同推进研究。",
  icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
};
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
