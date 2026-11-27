import { Header } from "@/components/ui";
import { ToastProvider } from "@/components/feedback";

export const dynamic = "force-dynamic";

export default function DashLayout({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <Header />
      <main className="mx-auto max-w-6xl px-4 py-5">{children}</main>
    </ToastProvider>
  );
}
