import type { Metadata } from "next";
import { Suspense } from "react";
import { InterviewRoom } from "@/components/InterviewRoom";
import Loading from "@/app/loading";

export const metadata: Metadata = { title: "Interview in progress" };

export default function Page({ params }: PageProps<"/interview/[sid]">) {
  return (
    <Suspense fallback={<Loading />}>
      <Inner params={params} />
    </Suspense>
  );
}

async function Inner({ params }: { params: PageProps<"/interview/[sid]">["params"] }) {
  const { sid } = await params;
  return <InterviewRoom sessionId={sid} />;
}
