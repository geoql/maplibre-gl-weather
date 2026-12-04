precision highp float;

in vec4 a_state;   // lon, lat, age, seed
in float a_corner; // 0 = head, 1 = tail

uniform sampler2D u_wind_u;
uniform sampler2D u_wind_v;
uniform vec2 u_wind_origin;
uniform vec2 u_wind_scale;
uniform vec2 u_wind_u_range;
uniform vec2 u_wind_v_range;
uniform float u_trail;
uniform float u_speed;
uniform float u_projection; // 1 = globe, 0 = mercator

out float v_alpha;

const float WEATHER_PI = 3.141592653589793;
const float METERS_PER_DEGREE = 111320.0;
const float MERCATOR_LIMIT = 85.05112878;

vec2 gridUv(vec2 lonlat) {
  return vec2(
    (lonlat.x - u_wind_origin.x) * u_wind_scale.x,
    (u_wind_origin.y - lonlat.y) * u_wind_scale.y
  );
}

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
  vec2 pos = a_state.xy;
  vec2 uv = gridUv(pos);
  vec2 bytes = vec2(texture(u_wind_u, uv).r, texture(u_wind_v, uv).r);
  vec2 wind = vec2(
    u_wind_u_range.x + bytes.x * 255.0 * u_wind_u_range.y,
    u_wind_v_range.x + bytes.y * 255.0 * u_wind_v_range.y
  );

  float cosLat = max(cos(radians(pos.y)), 0.02);
  vec2 back = vec2(
    wind.x / (METERS_PER_DEGREE * cosLat),
    wind.y / METERS_PER_DEGREE
  ) * u_trail * u_speed;

  vec2 at = a_corner > 0.5 ? pos - back : pos;
  at.x = mod(at.x + 180.0, 360.0) - 180.0;

  // Fade in over the first half second of a particle's life and taper the
  // streak from head (opaque) to tail (invisible).
  float appear = smoothstep(0.0, 0.5, a_state.z);
  v_alpha = mix(1.0, 0.0, a_corner) * appear;

  gl_Position = projectTile(mercator(at));
}
