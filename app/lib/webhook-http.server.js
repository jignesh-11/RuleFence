export const MAX_WEBHOOK_BODY_BYTES = 1_048_576;

export function methodNotAllowedResponse() {
  return new Response("Method Not Allowed", {
    status: 405,
    headers: { Allow: "POST" },
  });
}

export function precheckWebhookRequest(request) {
  if (request.method !== "POST") {
    return methodNotAllowedResponse();
  }

  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const parsedLength = Number(contentLengthHeader);
    if (Number.isFinite(parsedLength) && parsedLength > MAX_WEBHOOK_BODY_BYTES) {
      return new Response("Payload Too Large", { status: 413 });
    }
  }

  const hmacHeader = request.headers.get("x-shopify-hmac-sha256");
  if (!hmacHeader || hmacHeader.trim() === "") {
    return new Response("Unauthorized", { status: 401 });
  }

  return null;
}

export async function enforceWebhookBodyLimit(request) {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const parsedLength = Number(contentLengthHeader);
    if (Number.isFinite(parsedLength) && parsedLength > MAX_WEBHOOK_BODY_BYTES) {
      return new Response("Payload Too Large", { status: 413 });
    }
  }

  if (!request.body) {
    return null;
  }

  const reader = request.clone().body.getReader();
  let totalBytes = 0;
  try {
    let done = false;
    while (!done) {
      const chunk = await reader.read();
      done = chunk.done;
      if (done) {
        break;
      }
      totalBytes += chunk.value ? chunk.value.byteLength : 0;
      if (totalBytes > MAX_WEBHOOK_BODY_BYTES) {
        await reader.cancel();
        return new Response("Payload Too Large", { status: 413 });
      }
    }
  } finally {
    reader.releaseLock();
  }

  return null;
}
