import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { InterviewDetailView } from "@/components/recruiter/InterviewDetail";
import { LoadingRows } from "@/components/recruiter/States";

export const metadata: Metadata = { title: "Interview" };

export default function Page({ params }: PageProps<"/recruiter/interviews/[id]">) {
  return (
    <AppShell>
      <Suspense fallback={<LoadingRows rows={6} />}>
        <Inner params={params} />
      </Suspense>
    </AppShell>
  );
}

async function Inner({ params }: { params: PageProps<"/recruiter/interviews/[id]">["params"] }) {
  const { id } = await params;
  return <InterviewDetailView id={id} />;
}
