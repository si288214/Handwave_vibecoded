import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Handwave — Move the Music",
  description: "Control music with hand gestures using your camera.",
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
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
