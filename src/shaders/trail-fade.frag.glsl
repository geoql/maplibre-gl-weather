precision highp float;

// Full-screen pass: the trail buffer is faded towards transparent by drawing a
// wholly transparent quad and keeping what is already there, times `1 - fade`.
uniform float u_fade;

out highp vec4 fragColor;

void main() {
  fragColor = vec4(0.0, 0.0, 0.0, u_fade);
}
