import { locale } from "../lib/i18n";
import { FieldProblems } from "./components/field-problems";
import type { Metadata } from "next";
import "./globals.css";
import "./styles/tokens.css";
import "./styles/ui.css";
import "./styles/shell.css";
import "./styles/knowledge.css";
import "./styles/work.css";
import "./styles/admin.css";
import "./styles/code.css";
import { OperatorShell } from "./operator-shell";

export const dynamic = "force-dynamic";

// Every page gets a document title; pages may set their own with metadata.
export const metadata: Metadata = {
  title: { default: "AKP", template: "%s · AKP" },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang={locale()}>
      <body>
        <OperatorShell>{children}</OperatorShell>
        <FieldProblems />
      </body>
    </html>
  );
}
