// * the text of a file whose encoding nobody stated: a byte-order mark says it outright, else UTF-8 when the
// * bytes are valid UTF-8, else GB18030 (what a Windows editor in Chinese saves as "ANSI"), else UTF-8 with
// * replacement characters. `truncated` keeps a character cut in two at the end from becoming an error
export default function decodeText(bytes: Uint8Array, truncated?: boolean) {
  if(bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3), {stream: truncated});
  }

  if(bytes[0] === 0xFF && bytes[1] === 0xFE) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2), {stream: truncated});
  }

  if(bytes[0] === 0xFE && bytes[1] === 0xFF) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2), {stream: truncated});
  }

  try {
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes, {stream: truncated});
  } catch{}

  try {
    return new TextDecoder('gb18030', {fatal: true}).decode(bytes, {stream: truncated});
  } catch{}

  return new TextDecoder('utf-8').decode(bytes, {stream: truncated});
}
