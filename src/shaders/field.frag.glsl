precision highp float;

in vec2 v_merc;
in float v_pole;

uniform sampler2D u_frame_a;
uniform sampler2D u_frame_b;
uniform sampler2D u_ramp;
uniform float u_mix;
uniform float u_opacity;
uniform float u_fade;
uniform vec2 u_uv_origin; // lonMin, latMax (degrees)
uniform vec2 u_uv_scale;  // 1 / (width × step), 1 / (height × step)

out highp vec4 fragColor;

const float WEATHER_PI = 3.141592653589793;
// The last parallel of web mercator, where the globe's polar cap begins.
const float MERCATOR_LIMIT = 85.0511287798;

void main() {
  // Inverse mercator: the globe's y runs 0 at the north pole to 1 at the south.
  float lat = degrees(atan(sinh(WEATHER_PI * (1.0 - 2.0 * v_merc.y))));
  // Inside the polar cap the latitude runs on from the limit to the pole.
  if (v_pole != 0.0) {
    lat = sign(v_pole) * mix(MERCATOR_LIMIT, 90.0, abs(v_pole));
  }
  float lon = v_merc.x * 360.0 - 180.0;

  vec2 uv = vec2(
    (lon - u_uv_origin.x) * u_uv_scale.x,
    (u_uv_origin.y - lat) * u_uv_scale.y
  );

  float a = texture(u_frame_a, uv).r;
  float b = texture(u_frame_b, uv).r;
  float q = mix(a, b, u_mix);

  // Byte 255 is no data. The next byte down (254) must still draw.
  if (q > 254.5 / 255.0) {
    discard;
  }

  // The ramp carries its own alpha: a palette stop such as `#3b82d600` leaves
  // the basemap showing, so a dry cell can be transparent without a no-data
  // byte (whose edge would blend through the ramp under bilinear filtering).
  vec4 tint = texture(u_ramp, vec2(clamp(q, 0.0, 1.0), 0.5));
  float alpha = u_opacity * u_fade * tint.a;
  if (alpha <= 0.001) {
    discard;
  }

  fragColor = vec4(tint.rgb, alpha);
}
