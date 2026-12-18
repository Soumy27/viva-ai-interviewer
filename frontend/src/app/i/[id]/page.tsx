import type { Metadata } from "next";
import { Suspense } from "react";
import { CandidateStart } from "@/components/CandidateStart";
import Loading from "@/app/loading";

export const metadata: Metadata = { title: "Your interview" };

export default function Page({ params }: PageProps<"/i/[id]">) {
  return (
    <Suspense fallback={<Loading />}>
      <Inner params={params} />
    </Suspense>
  );
}

async function Inner({ params }: { params: PageProps<"/i/[id]">["params"] }) {
  const { id } = await params;
  return <CandidateStart interviewId={id} />;
}
