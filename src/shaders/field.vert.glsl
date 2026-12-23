// The field layer's vertex body. `a_pos` is MapLibre's tile-local position
// (0..8192, plus the ±32767 pole sentinel). v_merc carries the global mercator
// position so the fragment stage can turn it into lon/lat and sample the grid.
in vec2 a_pos;
uniform mat4 u_matrix;
uniform vec3 u_merc; // offsetX, offsetY, scale (1 / 2^zoom)
out vec2 v_merc;
out float v_pole;

void main() {
  vec2 local = a_pos / WEATHER_EXTENT;
  // Clamping folds the pole sentinel onto the texture edge instead of letting
  // it interpolate a wild mercator y across the polar cap.
  v_merc = clamp(u_merc.xy + local * u_merc.z, 0.0, 1.0);
  // The pole itself has no mercator y, so the clamp leaves the sentinel at the
  // 85° row and every cap triangle would draw that row, a fan of wedges. The
  // cap triangles run from the tile's edge vertices (v_pole 0) to the pole
  // (v_pole 1 north, -1 south); the fragment stage walks the latitude from the
  // edge to the pole across them.
  v_pole = a_pos.y < -2.0 * WEATHER_EXTENT ? 1.0
    : a_pos.y > 2.0 * WEATHER_EXTENT ? -1.0 : 0.0;
#ifdef GLOBE
  gl_Position = projectTile(a_pos);
#else
  gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0);
#endif
}
