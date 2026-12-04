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
uniform float u_speed;

const float METERS_PER_DEGREE = 111320.0;
const float MAX_LAT = 89.5;
const float NO_DATA = 254.5 / 255.0;

float rand(float n) {
  return fract(sin(n * 12.9898) * 43758.5453123);
}

vec2 gridUv(vec2 lonlat) {
  return vec2(
    (lonlat.x - u_wind_origin.x) * u_wind_scale.x,
    (u_wind_origin.y - lonlat.y) * u_wind_scale.y
  );
}

vec2 gridBytes(vec2 lonlat) {
  vec2 uv = gridUv(lonlat);
  return vec2(texture(u_wind_u, uv).r, texture(u_wind_v, uv).r);
}

bool hasData(vec2 lonlat) {
  vec2 bytes = gridBytes(lonlat);
  return bytes.x <= NO_DATA && bytes.y <= NO_DATA;
}

vec2 windAt(vec2 lonlat) {
  vec2 bytes = gridBytes(lonlat);
  return vec2(
    u_wind_u_range.x + bytes.x * 255.0 * u_wind_u_range.y,
    u_wind_v_range.x + bytes.y * 255.0 * u_wind_v_range.y
  );
}

vec2 spawned(float salt) {
  return vec2(rand(salt) * 360.0 - 180.0, rand(salt + 1.7) * 160.0 - 80.0);
}

void main() {
  vec4 state = a_state;
  vec2 pos = state.xy;
  float age = state.z + u_dt;
  float seed = state.w;
  float life = 25.0 + 95.0 * rand(seed * 91.7 + 3.3);

  bool live = hasData(pos);
  if (live) {
    vec2 wind = windAt(pos);
    float cosLat = max(cos(radians(pos.y)), 0.02);
    pos.x += wind.x / (METERS_PER_DEGREE * cosLat) * u_dt * u_speed;
    pos.y += wind.y / METERS_PER_DEGREE * u_dt * u_speed;
    pos.x = mod(pos.x + 180.0, 360.0) - 180.0;
    pos.y = clamp(pos.y, -MAX_LAT, MAX_LAT);
  }

  if (!live || age > life) {
    // Respawn somewhere the grid actually has wind. Four tries is enough for
    // a global grid; a small grid with holes simply keeps the last position.
    age = 0.0;
    seed = fract(seed + 0.61803398875);
    float salt = seed * 131.0;
    for (int i = 0; i < 4; i++) {
      vec2 candidate = spawned(salt + float(i) * 7.31);
      pos = candidate;
      if (hasData(candidate)) break;
    }
  }

  v_state = vec4(pos, age, seed);
}
