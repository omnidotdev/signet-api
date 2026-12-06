/**
 * A JSON document written piece by piece, so an export far larger than memory
 * streams to the caller as it is read.
 *
 * A part is plain JSON, or one of two lazy forms the writer resolves only when
 * it reaches them:
 * - a function, called for its value (read a section when it is written)
 * - an async iterable, written as an array one item at a time (rows read a
 *   page at a time). Its items must be plain JSON: they are written whole
 */
export type JsonPart =
  | null
  | boolean
  | number
  | string
  | readonly JsonPart[]
  | AsyncIterable<unknown>
  | (() => Promise<JsonPart> | JsonPart)
  | { readonly [key: string]: JsonPart | undefined };

const isAsyncIterable = (value: unknown): value is AsyncIterable<unknown> =>
  typeof value === "object" && value !== null && Symbol.asyncIterator in value;

/** The text of a JSON document, in pieces */
export async function* encodeJson(
  value: JsonPart | undefined,
): AsyncGenerator<string> {
  if (typeof value === "function") {
    yield* encodeJson(await value());

    return;
  }

  if (isAsyncIterable(value)) {
    yield "[";

    let first = true;

    for await (const item of value) {
      yield `${first ? "" : ","}${JSON.stringify(item ?? null)}`;
      first = false;
    }

    yield "]";

    return;
  }

  if (Array.isArray(value)) {
    yield "[";

    for (const [index, item] of value.entries()) {
      if (index > 0) yield ",";

      yield* encodeJson(item);
    }

    yield "]";

    return;
  }

  if (typeof value === "object" && value !== null) {
    yield "{";

    let first = true;

    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;

      yield `${first ? "" : ","}${JSON.stringify(key)}:`;
      first = false;

      yield* encodeJson(item);
    }

    yield "}";

    return;
  }

  yield JSON.stringify(value ?? null);
}

/** Text gathered before each write, so writes are not one per value */
const CHUNK_CHARS = 64 * 1024;

/**
 * A byte stream of a JSON document. Each read pulls only as much of the
 * document as one chunk needs, so rows are read no faster than the caller
 * takes them. A failure partway is reported to `onError` and errors the
 * stream: the caller sees a broken response, never a document that looks
 * complete but is missing data
 */
export const jsonStream = (
  document: JsonPart,
  onError: (error: unknown) => void,
): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  const parts = encodeJson(document);

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let text = "";

      try {
        while (text.length < CHUNK_CHARS) {
          const next = await parts.next();

          if (next.done) {
            if (text) controller.enqueue(encoder.encode(text));
            controller.close();

            return;
          }

          text += next.value;
        }

        controller.enqueue(encoder.encode(text));
      } catch (error) {
        onError(error);
        controller.error(new Error("export failed"));
      }
    },
    async cancel() {
      await parts.return(undefined);
    },
  });
};

/**
 * Every row of a query read a page at a time, in a stable order (keyset
 * paging: each page starts after the last row of the one before, so rows
 * written meanwhile never shift a page)
 * @param readPage - Reads up to `pageSize` rows after `after` (the first page
 * when undefined)
 */
export async function* pagedRows<Row>(
  readPage: (after: Row | undefined) => PromiseLike<Row[]>,
  pageSize: number,
): AsyncGenerator<Row> {
  let after: Row | undefined;

  for (;;) {
    const rows = await readPage(after);

    yield* rows;

    if (rows.length < pageSize) return;

    after = rows.at(-1);
  }
}

/**
 * ISO 8601 for a stored timestamp (as Postgres writes it, `2026-11-18
 * 21:01:22.344976+00`, or ISO), null when absent or unreadable
 */
export const isoTimestamp = (
  value: string | Date | null | undefined,
): string | null => {
  if (value === null || value === undefined) return null;

  const date =
    typeof value === "string"
      ? new Date(
          value
            .replace(" ", "T")
            .replace(/([+-]\d{2})$/, "$1:00")
            .replace(/([+-]\d{2})(\d{2})$/, "$1:$2"),
        )
      : value;

  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};
