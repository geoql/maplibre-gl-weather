/** Compile one GLSL stage, throwing the driver's log on failure. */
export function compile(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('could not create a shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`weather layer shader failed: ${log ?? 'unknown'}`);
  }
  return shader;
}

/**
 * Link a program, optionally declaring transform-feedback varyings.
 *
 * The varyings must be declared before linking, which is why this is the only
 * place a program is created.
 */
export function link(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
  varyings?: readonly string[],
  attributes?: readonly string[],
): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error('could not create a program');
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertex));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fragment));
  if (attributes) {
    attributes.forEach((name, index) => {
      gl.bindAttribLocation(program, index, name);
    });
  }
  if (varyings && varyings.length > 0) {
    gl.transformFeedbackVaryings(
      program,
      [...varyings],
      gl.INTERLEAVED_ATTRIBS,
    );
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`weather layer program failed: ${log ?? 'unknown'}`);
  }
  return program;
}
