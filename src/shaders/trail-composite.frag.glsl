precision highp float;

// Full-screen pass: put the accumulated trails on the map. The buffer holds
// premultiplied colour, so the source factor is ONE.
in vec2 v_uv;
uniform sampler2D u_trail;

out highp vec4 fragColor;

void main() {
  fragColor = texture(u_trail, v_uv);
}
