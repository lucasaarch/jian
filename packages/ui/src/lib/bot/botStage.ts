import {
  DirectionalLight,
  HemisphereLight,
  PCFShadowMap,
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
} from 'three';
import type { BotModel } from './BotModel';

/** The stage is this many times the square a bot is given, for hats and hops to rise out of it. */
export const STAGE_SCALE = 1.8;
/** How many units tall the bot's square is: a body two units across, with a little air. */
const SQUARE = 2.36;
const FOV = 20;
const MAX_PIXELS = 1200;
const MAX_PIXEL_RATIO = 2;

/**
 * Draws every bot. A browser keeps only a handful of WebGL contexts, so there is one, off screen,
 * and what it draws is copied to each bot's own canvas.
 */
class BotStage {
  private readonly renderer = new WebGLRenderer({ alpha: true, antialias: true });
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(FOV, 1, 1, 40);
  private size = 0;

  constructor() {
    const { renderer, scene, camera } = this;
    renderer.setPixelRatio(1);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    renderer.setClearColor(0, 0);

    const key = new DirectionalLight('#ffffff', 2.15);
    key.position.set(-2.6, 4.4, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = key.shadow.camera.bottom = -2.6;
    key.shadow.camera.right = key.shadow.camera.top = 2.6;
    key.shadow.camera.far = 14;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.03;
    key.shadow.radius = 6;
    key.shadow.intensity = 0.28;
    scene.add(new HemisphereLight('#ffffff', '#b9bcd6', 0.95), key);

    camera.position.set(0, 0.1, (SQUARE * STAGE_SCALE) / 2 / Math.tan((FOV * Math.PI) / 360));
    camera.lookAt(0, 0.1, 0);
  }

  draw(model: BotModel, canvas: HTMLCanvasElement, width = canvas.offsetWidth) {
    const ratio = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO);
    const pixels = Math.min(Math.round(width * ratio), MAX_PIXELS);
    if (pixels === 0) return;
    const context = canvas.getContext('2d');
    if (!context) return;
    if (canvas.width !== pixels || canvas.height !== pixels) {
      canvas.width = canvas.height = pixels;
    }
    // Grows to the largest bot and stays: a resize for each of them would cost every frame.
    if (pixels > this.size) {
      this.size = pixels;
      this.renderer.setSize(pixels, pixels, false);
    }
    this.renderer.setScissorTest(true);
    this.renderer.setScissor(0, 0, pixels, pixels);
    this.renderer.setViewport(0, 0, pixels, pixels);
    this.scene.add(model.root);
    try {
      this.renderer.render(this.scene, this.camera);
    } finally {
      this.scene.remove(model.root);
    }
    context.clearRect(0, 0, pixels, pixels);
    // WebGL counts from the bottom, so a smaller bot is in the canvas's lower left.
    context.drawImage(
      this.renderer.domElement,
      0,
      this.size - pixels,
      pixels,
      pixels,
      0,
      0,
      pixels,
      pixels,
    );
  }
}

let stage: BotStage | undefined;
export const botStage = (): BotStage => {
  stage ??= new BotStage();
  return stage;
};
