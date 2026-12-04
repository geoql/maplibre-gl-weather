precision highp float;

// Current state (lon, lat, age, seed) and the previous frame's, which is the
// other end of the one-step segment this particle draws.
in vec4 a_state;
in vec4 a_prev;
// `x` walks the segment (0 = previous position, 1 = head), `y` is the side of
// the quad: -1 or +1.
in vec2 a_corner;

uniform vec2 u_canvas;       // canvas size in device pixels
uniform float u_half_width;  // stroke half-width in device pixels
uniform float u_dt;
uniform vec4 u_color;
uniform float u_alpha;
uniform float u_projection;  // 1 = globe, 0 = mercator

out float v_alpha;

const float WEATHER_PI = 3.141592653589793;
const float MERCATOR_LIMIT = 85.05112878;

vec2 mercator(vec2 lonlat) {
  float maxLat = u_projection > 0.5 ? 89.5 : MERCATOR_LIMIT;
  float lat = clamp(lonlat.y, -maxLat, maxLat);
  float latRad = radians(lat);
  return vec2(
    (lonlat.x + 180.0) / 360.0,
    0.5 - log(tan(WEATHER_PI * 0.25 + latRad * 0.5)) / (2.0 * WEATHER_PI)
  );
}

void main() {
  vec2 head = a_state.xy;
  // A particle reborn this frame has no segment to draw: its previous position
  // belongs to a different place, and joining the two is the long static streak
  // this layer used to draw.
  if (a_state.z < 0.5 * u_dt) {
    v_alpha = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  vec2 tail = a_prev.xy;
  // Take the short way round the antimeridian.
  if (abs(head.x - tail.x) > 180.0) {
    tail.x += head.x > tail.x ? 360.0 : -360.0;
  }

  vec4 a = projectTile(mercator(tail));
  vec4 b = projectTile(mercator(head));
  // A stroke with one end behind the camera straddles the globe's horizon: the
  // projection interpolates across w and stretches it into a long ray. Both ends
  // have to be in front for the stroke to mean anything.
  if (a.w <= 0.0 || b.w <= 0.0) {
    v_alpha = 0.0;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  // A stroke is a quad around the segment: two projected ends, offset
  // perpendicular to the segment by half its width, in screen space.
  vec2 ndcA = a.xy / a.w;
  vec2 ndcB = b.xy / b.w;
  vec2 delta = ndcB - ndcA;
  float length = length(delta);
  delta = length > 1e-7 ? delta / length : vec2(0.0);
  vec2 normal = vec2(-delta.y, delta.x) * (u_half_width * 2.0 / u_canvas);

  vec4 base = mix(a, b, a_corner.x);
  gl_Position = base + vec4(normal * a_corner.y * base.w, 0.0, 0.0);

  // The trail buffer holds the history; the head is drawn brightest so a fresh
  // stroke reads as the leading edge of a streak.
  v_alpha = mix(0.15, 1.0, a_corner.x) * u_alpha;
}
