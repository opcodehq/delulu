/** Reads a bounded JSON response body. */
export const readBoundedJson = async (
  response: Response,
  maxBytes: number
): Promise<unknown> => {
  if (!response.body) {
    throw new Error("Empty response");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        break;
      }
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        throw new Error("Response limit exceeded");
      }
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel();
  }
  const combined = new Uint8Array(size);
  let position = 0;
  for (const chunk of chunks) {
    combined.set(chunk, position);
    position += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(combined));
};
