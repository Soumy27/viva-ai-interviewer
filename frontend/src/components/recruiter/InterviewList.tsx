"use client";

import Link from "next/link";
import { fmtDate, type Interview } from "@/lib/api";
import { ErrorNote, LoadingRows, PageTitle } from "./States";
import { useLoad } from "./useLoad";

export function InterviewList() {
  const { data, error, reload } = useLoad<Interview[]>("/api/interviews");

  return (
    <div className="max-w-[1100px]">
      <PageTitle
        title="Interviews"
        sub={data ? `${data.length} ${data.length === 1 ? "role" : "roles"} · ${data.reduce((a, i) => a + (i.session_count || 0), 0)} candidates interviewed or invited` : undefined}
        actions={
          <Link href="/recruiter/new" className="btn btn-primary">
            New interview
          </Link>
        }
      />

      <div className="mt-8">
        {error ? (
          <ErrorNote message={error} onRetry={reload} />
        ) : !data ? (
          <LoadingRows />
        ) : data.length === 0 ? (
          <div className="card px-6 py-10">
            <h2 className="text-[16px] font-semibold">No interviews yet</h2>
            <p className="mt-1.5 max-w-[56ch] text-muted">
              Set one up around a role: name what you want to assess, and Viva writes a fixed question for each criterion
              that every candidate will be asked.
            </p>
            <Link href="/recruiter/new" className="btn btn-primary mt-5">
              Set up the first interview
            </Link>
          </div>
        ) : (
          <table className="w-full text-left">
            <thead>
              <tr className="text-[12px] text-faint">
                <th className="pb-2 font-normal">Role</th>
                <th className="hidden pb-2 font-normal sm:table-cell">Criteria</th>
                <th className="pb-2 text-right font-normal">Length</th>
                <th className="pb-2 text-right font-normal">Candidates</th>
                <th className="hidden pb-2 text-right font-normal md:table-cell">Created</th>
              </tr>
            </thead>
            <tbody>
              {data.map((iv) => (
                <tr key={iv.id} className="rule-t group">
                  <td className="py-3.5 pr-4">
                    <Link href={`/recruiter/interviews/${iv.id}`} className="font-medium group-hover:underline underline-offset-4">
                      {iv.title}
                    </Link>
                  </td>
                  <td className="hidden max-w-[360px] truncate py-3.5 pr-4 text-muted sm:table-cell">
                    {iv.criteria.map((c) => c.name).join(", ")}
                  </td>
                  <td className="num py-3.5 text-right">
                    {iv.duration_mins} <span className="text-faint">min</span>
                  </td>
                  <td className={`num py-3.5 text-right ${iv.session_count ? "" : "text-faint"}`}>{iv.session_count || 0}</td>
                  <td className="num hidden py-3.5 text-right text-muted md:table-cell">{fmtDate(iv.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
