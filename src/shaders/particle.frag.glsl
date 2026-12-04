precision highp float;

in float v_alpha;
uniform vec4 u_color;
out highp vec4 fragColor;

void main() {
  if (v_alpha <= 0.01) {
    discard;
  }
  fragColor = vec4(u_color.rgb, u_color.a * v_alpha);
}
