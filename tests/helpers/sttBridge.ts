// Stands in for convex/lib/sttUpload's postMultipart in tests that run whole actions: it reads the piped file to the end,
// builds the same FormData the old code sent and gives it to the test's own stubbed fetch, so those tests keep checking
// what ElevenLabs was sent (a file, never a link) without a network. The real uploader has its own tests (sttUpload.test.ts).
type File_ = { name: string; type: string; size: number | null; body: AsyncIterable<Uint8Array> };

export async function bridgeToFetch(url: string, headers: Record<string, string>, fields: Record<string, string>, file: File_): Promise<{ status: number; text: string }> {
  const parts: Uint8Array[] = [];
  for await (const c of file.body) parts.push(c);
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  form.append("file", new Blob(parts as BlobPart[], { type: file.type }), file.name);
  const res = await fetch(url, { method: "POST", headers, body: form });
  return { status: res.status, text: await res.text() };
}
