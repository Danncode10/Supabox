import { Suspense } from "react";
import { SharePortal } from "@/components/share/share-portal";

async function ShareDatasetLoader({
  params,
  searchParams,
}: {
  params: Promise<{ datasetId: string }>;
  searchParams: Promise<{ w?: string }>;
}) {
  const { datasetId } = await params;
  const { w } = await searchParams;
  return <SharePortal datasetId={datasetId} slug={w ?? ""} />;
}

export default function ShareDatasetPage(props: {
  params: Promise<{ datasetId: string }>;
  searchParams: Promise<{ w?: string }>;
}) {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-background" />}>
      <ShareDatasetLoader params={props.params} searchParams={props.searchParams} />
    </Suspense>
  );
}
