precision highp float;

// One particle: lon, lat, age (seconds), seed (0..1).
in vec4 a_state;
out vec4 v_state;

uniform sampler2D u_wind_u;
uniform sampler2D u_wind_v;
uniform vec2 u_wind_origin; // lonMin, latMax
uniform vec2 u_wind_scale;  // 1 / (width × step), 1 / (height × step)
uniform vec2 u_wind_u_range; // offset, scale
uniform vec2 u_wind_v_range; // offset, scale
uniform float u_dt;
// Degrees of longitude a 1 m/s wind crosses this frame. It comes from the map's
// own scale, so the pixel step is the same at every zoom.
uniform float u_step;
// Where a new particle may be born: the visible lon/lat box.
uniform vec4 u_viewport; // lonMin, latMin, lonMax, latMax

const float NO_DATA = 254.5 / 255.0;
const float WEATHER_PI = 3.141592653589793;

float rand(float n) {
  return fract(sin(n * 12.9898) * 43758.5453123);
}

/** Normalised web-mercator position, 0..1, which is what `projectTile` reads. */
vec2 mercator(vec2 lonlat) {
  float lat = clamp(lonlat.y, -85.05112878, 85.05112878);
  float latRad = radians(lat);
  return vec2(
    (lonlat.x + 180.0) / 360.0,
    0.5 - log(tan(WEATHER_PI * 0.25 + latRad * 0.5)) / (2.0 * WEATHER_PI)
  );
}

vec2 gridUv(vec2 lonlat) {
  return vec2(
    (lonlat.x - u_wind_origin.x) * u_wind_scale.x,
    (u_wind_origin.y - lonlat.y) * u_wind_scale.y
  );
}

vec2 windAt(vec2 lonlat) {
  vec2 bytes = vec2(
    texture(u_wind_u, gridUv(lonlat)).r,
    texture(u_wind_v, gridUv(lonlat)).r
  );
  return vec2(
    u_wind_u_range.x + bytes.x * 255.0 * u_wind_u_range.y,
    u_wind_v_range.x + bytes.y * 255.0 * u_wind_v_range.y
  );
}

bool hasData(vec2 lonlat) {
  vec2 bytes = vec2(
    texture(u_wind_u, gridUv(lonlat)).r,
    texture(u_wind_v, gridUv(lonlat)).r
  );
  return bytes.x <= NO_DATA && bytes.y <= NO_DATA;
}

/**
 * Whether a point is on screen. `getBounds()` reports the whole world on a globe
 * at low zoom, so seeding over it alone would put half the particles on the far
 * side, where they are hidden and cannot be seen: the density would halve as the
 * camera pulls back. A candidate that does not project into the canvas is
 * rejected instead.
 */
bool isVisible(vec2 lonlat) {
  vec4 clip = projectTile(mercator(lonlat));
  if (clip.w <= 0.0) return false;
  vec2 ndc = clip.xy / clip.w;
  return abs(ndc.x) <= 1.0 && abs(ndc.y) <= 1.0;
}

/** A birth position: uniform over the visible box, on screen, with wind. */
vec2 spawn(float salt) {
  vec2 candidate = vec2(0.0);
  for (int i = 0; i < 8; i += 1) {
    float s = salt + float(i) * 7.31;
    candidate = vec2(
      mix(u_viewport.x, u_viewport.z, rand(s)),
      mix(u_viewport.y, u_viewport.w, rand(s + 3.7))
    );
    if (isVisible(candidate) && hasData(candidate)) break;
  }
  return candidate;
}

void main() {
  vec4 state = a_state;
  vec2 pos = state.xy;
  float age = state.z + u_dt;
  float seed = state.w;
  float life = 6.0 + 14.0 * rand(seed * 91.7 + 3.3);

  bool live = hasData(pos) && isVisible(pos);
  if (live) {
    vec2 wind = windAt(pos);
    // A degree of latitude covers 1/cos(lat) of the pixels a degree of longitude
    // does, so scaling it keeps the step the same on screen.
    float cosLat = max(cos(radians(pos.y)), 0.02);
    pos.x += wind.x * u_step;
    pos.y += wind.y * u_step * cosLat;
    pos.x = mod(pos.x + 180.0, 360.0) - 180.0;
    pos.y = clamp(pos.y, -85.0, 85.0);
  }

  if (!live || age > life) {
    // Reborn: age restarts at 0, which the draw stage reads as "nothing to draw
    // yet", so a respawn never leaves a line from the old place to the new one.
    age = 0.0;
    seed = fract(seed + 0.61803398875);
    pos = spawn(seed * 131.0);
  }

  v_state = vec4(pos, age, seed);
}
