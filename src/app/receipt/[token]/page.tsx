import { notFound } from "next/navigation";
import { getReceiptByShareToken } from "@/modules/receipts/service";
import { PrintableReceiptView } from "@/components/receipts/PrintableReceiptView";

export const dynamic = "force-dynamic";

export default async function PublicReceiptPage(props: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await props.params;
  const data = await getReceiptByShareToken(token);

  if (!data) {
    notFound();
  }

  return <PrintableReceiptView data={data} />;
}
