// Clean up a freehand stroke: drop jitter (Ramer-Douglas-Peucker), then round
// the corners (Chaikin). Works on {x, y} points in screen pixels so the result
// looks the same at every zoom level.

export function sqSegDist(p, a, b) {
  let x = a.x, y = a.y;
  let dx = b.x - x, dy = b.y - y;
  if (dx !== 0 || dy !== 0) {
    const t = ((p.x - x) * dx + (p.y - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) { x = b.x; y = b.y; }
    else if (t > 0) { x += dx * t; y += dy * t; }
  }
  dx = p.x - x; dy = p.y - y;
  return dx * dx + dy * dy;
}

// Iterative RDP (no recursion, so very long strokes can't overflow the stack)
export function simplifyPoints(points, tolerance = 3) {
  if (points.length <= 2) return points;
  const sqTol = tolerance * tolerance;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop();
    let maxDist = sqTol, index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = sqSegDist(points[i], points[first], points[last]);
      if (d > maxDist) { maxDist = d; index = i; }
    }
    if (index !== -1) {
      keep[index] = 1;
      stack.push([first, index], [index, last]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

// Chaikin corner cutting; endpoints stay fixed so the stroke starts and ends
// exactly where the user put it.
export function smoothPoints(points, iterations = 2) {
  let pts = points;
  for (let n = 0; n < iterations && pts.length > 2; n++) {
    const out = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      out.push(
        { x: 0.75 * a.x + 0.25 * b.x, y: 0.75 * a.y + 0.25 * b.y },
        { x: 0.25 * a.x + 0.75 * b.x, y: 0.25 * a.y + 0.75 * b.y }
      );
    }
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

// ---- Geographic helpers (lat/lng in degrees) ----

export function haversine(a, b) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// RDP on a lat/lng path with the tolerance given in metres. Returns the
// original point objects (no re-projection), so endpoints are untouched.
export function simplifyLatLng(path, toleranceMeters = 5) {
  if (path.length <= 2) return path;
  const lat0 = path[0].lat * Math.PI / 180;
  const pts = path.map(p => ({
    x: p.lng * Math.cos(lat0) * 111320,
    y: p.lat * 110540,
    p
  }));
  return simplifyPoints(pts, toleranceMeters).map(o => o.p);
}

// Parse a GPX document into stroke paths and waypoints.
export function parseGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Not a valid GPX file');

  const readPoints = (container, tag) =>
    Array.from(container.getElementsByTagName(tag))
      .map(n => ({ lat: parseFloat(n.getAttribute('lat')), lng: parseFloat(n.getAttribute('lon')) }))
      .filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng));

  let strokes = Array.from(doc.getElementsByTagName('trkseg')).map(seg => readPoints(seg, 'trkpt'));
  if (strokes.every(s => s.length < 2)) {
    strokes = Array.from(doc.getElementsByTagName('rte')).map(r => readPoints(r, 'rtept'));
  }
  strokes = strokes.filter(s => s.length >= 2);

  const waypoints = readPoints(doc.documentElement, 'wpt');
  return { strokes, waypoints };
}
