import { fullScreenPass } from "../src/camera-sim.tsl.ts";
import { shaderHarness } from "../scripts/shaderText.mts";

export { shaderHarness };

export function shaderBuilder(language: "WGSL" | "GLSL") {
  const { renderer, build } = shaderHarness(language);
  let shader = "";
  renderer.render = (mesh, camera) => { shader = build(mesh, camera).fragmentShader; };
  return (node: Parameters<typeof fullScreenPass>[0]) => {
    shader = "";
    const quad = fullScreenPass(node);
    quad.render(renderer);
    quad.material.dispose();
    return shader;
  };
}
