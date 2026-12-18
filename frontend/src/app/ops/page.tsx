import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { OpsView } from "@/components/recruiter/OpsView";

export const metadata: Metadata = { title: "Operations" };

export default function Page() {
  return (
    <AppShell>
      <OpsView />
    </AppShell>
  );
}
