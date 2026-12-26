/** Print a shader's text without a GPU: three's own builder runs, and nothing is drawn. */
import * as THREE from "three/webgpu";

export function shaderHarness(language: "WGSL" | "GLSL") {
  const renderer = new THREE.WebGPURenderer({ canvas: { width: 64, height: 32, style: {} } as HTMLCanvasElement,
    forceWebGL: language === "GLSL" });
  // Only the shader builder runs. The backend needs limits and sample counts for the output target.
  Object.assign(renderer, { _bindings: undefined, hasFeature: () => false, hasCompatibility: () => false });
  Object.assign(renderer.backend, { capabilities: { getUniformBufferLimit: () => 65536 } });
  const backend = renderer.backend as unknown as { utils?: { getTextureSampleData?: () => object } };
  (backend.utils ??= {}).getTextureSampleData = () => ({ primarySamples: 1 });
  const Builder = THREE[language === "GLSL" ? "GLSLNodeBuilder" : "WGSLNodeBuilder"];
  const build = (mesh: THREE.Object3D, camera: THREE.Camera) => {
    // The installed three declarations omit the builder's shader output and build method.
    const builder = new Builder(mesh, renderer) as InstanceType<typeof Builder> & {
      build(): void; vertexShader: string; fragmentShader: string;
    };
    Object.assign(builder, { scene: new THREE.Scene(), camera });
    builder.build();
    return builder;
  };
  return { renderer, build };
}
