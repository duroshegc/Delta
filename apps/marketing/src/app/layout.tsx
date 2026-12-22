import type { Metadata } from "next";
import type { ReactNode } from "react";
import { DM_Sans, Plus_Jakarta_Sans } from "next/font/google";
import { Chrome } from "@/components/chrome";
import "./globals.css";

const body = DM_Sans({ subsets: ["latin"], variable: "--font-body-next" });
const display = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-display-next" });

export const metadata: Metadata = {
  title: "Delta",
  description: "Live video dating and profile discovery. Meet someone new right now.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${body.variable} ${display.variable}`}>
      <body>
        <Chrome>{children}</Chrome>
      </body>
    </html>
  );
}
