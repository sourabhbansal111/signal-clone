import type { Metadata } from "next";
import "./globals.css";
import "./signal-theme.css";

export const metadata: Metadata = {
  title: "Secure Messaging Platform | Signal Private Messenger",
  description: "Secure Messaging Platform — a Signal-inspired messaging experience.",
  icons: { icon: "/favicon.svg" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
