import * as THREE from "three";
import { SparkRenderer } from "@sparkjsdev/spark";

export const getEngine = async () => ({
  renderer: new THREE.WebGLRenderer(),
  spark: new SparkRenderer({ renderer: null as never }),
  glRenderer: "",
  softwareGpu: false,
  scene: new THREE.Scene(),
  refCam: new THREE.PerspectiveCamera(),
  cam: {},
  clear: 0,
  noDof: false,
  sortGaveUp: 0,
});

export const renderFrame = async () => undefined;
