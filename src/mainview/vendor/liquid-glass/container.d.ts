// Minimal typings for the vendored liquid-glass-js container. See LICENSE.md
// for the upstream source and the three patches applied to it.
export type GlassShape = 'rounded' | 'circle' | 'pill';

export interface ContainerOptions {
  borderRadius?: number;
  type?: GlassShape;
  tintOpacity?: number;
}

export declare class Container {
  constructor(options?: ContainerOptions);
  element: HTMLDivElement;
  canvas: HTMLCanvasElement;
  /** WebGL handles, filled once the shader compiles. */
  gl_refs: {
    gl?: WebGLRenderingContext;
    resolutionLoc?: WebGLUniformLocation;
    borderRadiusLoc?: WebGLUniformLocation;
  };
  width: number;
  height: number;
  borderRadius: number;
  type: GlassShape;
  tintOpacity: number;
  webglInitialized: boolean;
  children: unknown[];
  render?: () => void;

  static instances: Container[];
  static pageSnapshot: HTMLCanvasElement | null;
  static isCapturing: boolean;
  static waitingForSnapshot: Container[];

  /** instance method in the vendored source — call it on a mounted container */
  capturePageSnapshot(root?: HTMLElement, scale?: number): Promise<HTMLCanvasElement>;

  addChild(child: unknown): unknown;
  removeChild(child: unknown): void;
  updateSizeFromDOM(): void;
  updateSnapshot(): void;
  initWebGL(): void;
}
