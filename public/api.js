export async function api(pathname) {
  const res = await fetch(pathname, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(res.status + ' ' + res.statusText);
  return res.json();
}

const blobs = new Map();
export function blobText(turn, path, side, root = 0) {
  const key = new URLSearchParams({ turn, path, side, root }).toString();
  let request = blobs.get(key);
  if (request) blobs.delete(key);
  else {
    request = api('/api/file?' + key).then(data => data.text ?? '').catch(() => {
      if (blobs.get(key) === request) blobs.delete(key);
      return null;
    });
  }
  blobs.set(key, request);
  if (blobs.size > 16) blobs.delete(blobs.keys().next().value);
  return request;
}
