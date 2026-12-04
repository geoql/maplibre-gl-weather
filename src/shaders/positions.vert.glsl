// Default vertex body for `globeProgramSource`. A layer passes its own body;
// this one is a minimal, projection-aware quad for consumers building on the
// helper. `a_pos` is MapLibre's tile-local position, 0..8192.
in vec2 a_pos;
uniform mat4 u_matrix;
out vec2 v_uv;

void main() {
  v_uv = a_pos / WEATHER_EXTENT;
#ifdef GLOBE
  gl_Position = projectTile(a_pos);
#else
  gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0);
#endif
}
