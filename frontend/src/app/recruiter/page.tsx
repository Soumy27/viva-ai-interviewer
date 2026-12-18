import type { Metadata } from "next";
import { AppShell } from "@/components/AppShell";
import { InterviewList } from "@/components/recruiter/InterviewList";

export const metadata: Metadata = { title: "Interviews" };

export default function Page() {
  return (
    <AppShell>
      <InterviewList />
    </AppShell>
  );
}
