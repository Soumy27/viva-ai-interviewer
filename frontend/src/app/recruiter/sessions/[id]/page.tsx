import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { SessionReview } from "@/components/recruiter/SessionReview";
import { LoadingRows } from "@/components/recruiter/States";

export const metadata: Metadata = { title: "Candidate review" };

export default function Page({ params }: PageProps<"/recruiter/sessions/[id]">) {
  return (
    <AppShell>
      <Suspense fallback={<LoadingRows rows={8} />}>
        <Inner params={params} />
      </Suspense>
    </AppShell>
  );
}

async function Inner({ params }: { params: PageProps<"/recruiter/sessions/[id]">["params"] }) {
  const { id } = await params;
  return <SessionReview id={id} />;
}
