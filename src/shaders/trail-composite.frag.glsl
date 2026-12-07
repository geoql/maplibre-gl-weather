precision highp float;

// Full-screen pass: put the accumulated trails on the map. The buffer holds
// premultiplied colour, so the source factor is ONE.
in vec2 v_uv;
uniform sampler2D u_trail;
// The layer's run-time opacity (setOpacity): it scales the premultiplied
// colour as a whole, so the trails dim without being dropped.
uniform float u_opacity;

out highp vec4 fragColor;

void main() {
  fragColor = texture(u_trail, v_uv) * u_opacity;
}
