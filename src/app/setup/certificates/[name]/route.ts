import { certificateKeyForFile } from "@/lib/auth/certificates";
import { certificateDer } from "@/lib/auth/certificate-crypto";
import { downloadAccess, certificateForDownload } from "@/lib/setup/download-access";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const key = certificateKeyForFile(name);
  const access = key ? await downloadAccess() : null;
  // The parents' certificate is Settings' alone: an open setup, which has no person behind it, sets up staff sign-in only.
  if (!key || !access || (key === "parent-microsoft" && access.createdBy === null)) return new Response("Not found", { status: 404 });
  const der = certificateDer((await certificateForDownload(key, access)).certificatePem);
  return new Response(new Uint8Array(der), { headers: {
    "content-type": "application/pkix-cert", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store",
  } });
}
