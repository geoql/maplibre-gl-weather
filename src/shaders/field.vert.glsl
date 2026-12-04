// The field layer's vertex body. `a_pos` is MapLibre's tile-local position
// (0..8192, plus the ±32767 pole sentinel). v_merc carries the global mercator
// position so the fragment stage can turn it into lon/lat and sample the grid.
in vec2 a_pos;
uniform mat4 u_matrix;
uniform vec3 u_merc; // offsetX, offsetY, scale (1 / 2^zoom)
out vec2 v_merc;

void main() {
  vec2 local = a_pos / WEATHER_EXTENT;
  // Clamping folds the pole sentinel onto the texture edge instead of letting
  // it interpolate a wild mercator y across the polar cap.
  v_merc = clamp(u_merc.xy + local * u_merc.z, 0.0, 1.0);
#ifdef GLOBE
  gl_Position = projectTile(a_pos);
#else
  gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0);
#endif
}
