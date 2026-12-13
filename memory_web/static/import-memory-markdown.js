export async function prepareMemoryImport(file, [startMarker, endMarker]) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  // Keep only enough bytes to recognize a marker line, even in a very large export.
  const markerLength = Math.max(encoder.encode(startMarker).length, encoder.encode(endMarker).length);
  const prefix = new Uint8Array(markerLength + 4); // Also allow UTF-8 BOM and CRLF.
  let start = null, end = null, lineStart = 0, length = 0, offset = 0;
  const invalid = "这份文件里的琥珀之心记忆卡起止标记不成对，请重新导出或检查文件。";
  const examineLine = (nextLine) => {
    if (length <= prefix.length) {
      const text = decoder.decode(prefix.subarray(0, length)).replace(/\r$/, "");
      if (text === startMarker) {
        if (start !== null) throw new Error(invalid);
        start = nextLine;
      } else if (text === endMarker) {
        if (start === null || end !== null) throw new Error(invalid);
        end = lineStart;
      }
    }
    lineStart = nextLine;
    length = 0;
  };

  const reader = file.stream().getReader();
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      let index = 0;
      while (index < value.length) {
        const newline = value.indexOf(10, index);
        const limit = newline === -1 ? value.length : newline;
        if (length < prefix.length) {
          prefix.set(value.subarray(index, Math.min(limit, index + prefix.length - length)), length);
        }
        length += limit - index;
        index = limit + 1;
        if (newline !== -1) examineLine(offset + index);
      }
      offset += value.length;
    }
    examineLine(offset);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  if (start === null) return file;
  if (end === null) throw new Error(invalid);
  if (start === end) throw new Error("这份导出没有可导入的记忆卡。");
  return file.slice(start, end, file.type);
}
