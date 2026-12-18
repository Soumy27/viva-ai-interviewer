import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { NewInterview } from "@/components/recruiter/NewInterview";

export const metadata: Metadata = { title: "New interview" };

export default function Page() {
  return (
    <AppShell>
      <NewInterview />
    </AppShell>
  );
}
