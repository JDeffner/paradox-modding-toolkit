import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { MeshPreviewScene } from "@px-lsp/protocol/meshPreview";
import { renderGeometry } from "./geometry";
import { MeshRig, displayMatrix, inverseBindMatrix } from "./animation";
import { ParticleLayer } from "./particles";

export interface ViewSettings {
  mode: string;
  lod: number;
  backfaces: boolean;
  axes: boolean;
  bones: boolean;
  clipEnabled: boolean;
  clip: number;
  background: string;
}

export interface CameraState {
  position: number[];
  target: number[];
  near: number;
  far: number;
}

export class MeshViewport {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(40, 1, 0.01, 10000);
  private readonly controls: OrbitControls;
  private readonly root = new THREE.Group();
  private readonly overlay = new THREE.Group();
  private readonly axes = new THREE.AxesHelper(1);
  private readonly bounds = new THREE.Box3();
  private readonly box = new THREE.Box3Helper(this.bounds, 0x8d9aa8);
  private readonly clip = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  private readonly meshes = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>>();
  private readonly textures = new Map<string, THREE.Texture>();
  private readonly hidden = new Set<string>();
  private readonly rigs: (MeshRig | undefined)[] = [];
  private boneNames: string[] = [];
  private data?: MeshPreviewScene;
  private overlayLines?: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private overlaySize = 1;
  private particles?: ParticleLayer;
  private readonly checker: THREE.CanvasTexture;
  private readonly resizeObserver: ResizeObserver;
  private settings?: ViewSettings;
  private selected?: string;
  private revision = 0;
  private syncing = false;
  private framed = false;

  constructor(
    private readonly element: HTMLElement,
    private readonly onSelect: (id: string) => void,
    private readonly onCamera: (state: CameraState) => void,
    private readonly onTextureError: (id: string, message: string) => void,
    private readonly onFrameStatus: (message: string) => void
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.localClippingEnabled = true;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x20242a);
    element.prepend(this.renderer.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.mouseButtons.MIDDLE = THREE.MOUSE.PAN;
    this.controls.addEventListener("change", () => {
      this.render();
      if (!this.syncing) this.onCamera(this.cameraState());
    });
    const key = new THREE.DirectionalLight(0xffffff, 2.5);
    key.position.set(3, 5, 4);
    const fill = new THREE.DirectionalLight(0xbacde3, 1.3);
    fill.position.set(-4, 1, -3);
    this.scene.add(
      new THREE.HemisphereLight(0xffffff, 0x525158, 2),
      key,
      fill,
      this.root,
      this.axes,
      this.box
    );
    this.root.add(this.overlay);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d")!;
    for (let y = 0; y < 8; y++)
      for (let x = 0; x < 8; x++) {
        ctx.fillStyle = (x + y) % 2 ? "#444b53" : "#d1d6db";
        ctx.fillRect(x * 16, y * 16, 16, 16);
      }
    this.checker = new THREE.CanvasTexture(canvas);
    this.checker.colorSpace = THREE.SRGBColorSpace;
    this.checker.wrapS = this.checker.wrapT = THREE.RepeatWrapping;
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(element);
    let down = [0, 0];
    this.renderer.domElement.addEventListener("pointerdown", (event) => {
      down = [event.clientX, event.clientY];
    });
    this.renderer.domElement.addEventListener("pointerup", (event) => {
      if (event.button !== 0 || Math.hypot(event.clientX - down[0], event.clientY - down[1]) > 4) return;
      const rect = this.renderer.domElement.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(
        new THREE.Vector2(
          ((event.clientX - rect.left) / rect.width) * 2 - 1,
          1 - ((event.clientY - rect.top) / rect.height) * 2
        ),
        this.camera
      );
      const visible = [...this.meshes.values()].filter((mesh) => mesh.visible);
      for (const mesh of visible) if (mesh instanceof THREE.SkinnedMesh) mesh.computeBoundingSphere();
      const hits = ray.intersectObjects(visible);
      const hit = hits.find(
        (item) => !this.settings?.clipEnabled || this.clip.distanceToPoint(item.point) >= 0
      );
      if (hit) this.onSelect(hit.object.userData.partId as string);
    });
    this.renderer.domElement.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      this.onTextureError("", "The graphics context was lost. Reopen this preview to restore it.");
    });
    this.resize();
  }

  private resize(): void {
    const { width, height } = this.element.getBoundingClientRect();
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  setScene(data: MeshPreviewScene): void {
    this.clear();
    this.data = data;
    const revision = this.revision;
    this.root.scale.setScalar(data.scale);
    if (data.particles) {
      this.particles = new ParticleLayer(
        data.particles,
        (message) => this.onTextureError("", message),
        () => this.render()
      );
      this.root.add(this.particles.group);
      this.particles.setTime(1);
    }
    for (const skeleton of data.skeletons) {
      try {
        const rig = new MeshRig(skeleton);
        this.rigs.push(rig);
        this.root.add(rig.group);
      } catch (error) {
        this.rigs.push(undefined);
        this.onTextureError("", `Stored pose only: ${String(error)}`);
      }
    }
    this.boneNames = [
      ...new Set(data.skeletons.flatMap((skeleton) => skeleton.bones.map((bone) => bone.name))),
    ];
    for (const part of data.parts) {
      const values = renderGeometry(part);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(values.positions, 3));
      if (values.normals) geometry.setAttribute("normal", new THREE.BufferAttribute(values.normals, 3));
      if (values.uv) geometry.setAttribute("uv", new THREE.BufferAttribute(values.uv, 2));
      geometry.setIndex(new THREE.BufferAttribute(values.indices, 1));
      if (!values.normals) geometry.computeVertexNormals();
      const material = new THREE.MeshStandardMaterial({ color: 0xc5c9cc, roughness: 0.75, metalness: 0 });
      let mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
      if (part.skin && this.rigs[part.skin.skeleton]) {
        const rig = this.rigs[part.skin.skeleton];
        if (!rig) throw new Error(`Part '${part.name}' has no skeleton.`);
        const skin = rig.attributes(part.skin);
        geometry.setAttribute("skinIndex", skin.indices);
        geometry.setAttribute("skinWeight", skin.weights);
        const skinned = new THREE.SkinnedMesh(geometry, material);
        skinned.bind(rig.skeleton, new THREE.Matrix4());
        skinned.frustumCulled = false;
        mesh = skinned;
      } else mesh = new THREE.Mesh(geometry, material);
      mesh.userData = { partId: part.id, lod: part.lod };
      this.meshes.set(part.id, mesh);
      this.root.add(mesh);
      const diffuse = part.textures.find((texture) =>
        /^(diff|diffuse|texture_diffuse|albedo)$/i.test(texture.slot)
      );
      if (diffuse?.imageUri) {
        const uri = diffuse.imageUri;
        let texture = this.textures.get(uri);
        if (!texture) {
          texture = new THREE.TextureLoader().load(
            uri,
            () => {
              if (revision === this.revision) this.render();
            },
            undefined,
            () => {
              if (revision === this.revision)
                this.onTextureError(part.id, `Could not display texture: ${diffuse.reference}`);
            }
          );
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
          this.textures.set(uri, texture);
        }
        mesh.userData.texture = texture;
      }
    }
    this.root.updateMatrixWorld(true);
    this.bounds.makeEmpty();
    for (const mesh of this.meshes.values()) this.bounds.expandByObject(mesh);
    if (this.particles) this.bounds.union(this.particles.bounds);
    const size = this.bounds.getSize(new THREE.Vector3()).length() || 1;
    this.axes.scale.setScalar(size * 0.2);
    this.overlaySize = size / Math.max(Math.abs(data.scale), 0.000001);
    this.updateSkeletons();
    if (this.settings) this.configure(this.settings);
    if (!this.framed) {
      this.fit();
    }
    this.select(this.selected);
    this.setTime(0);
    this.render();
  }

  private updateSkeletons(): void {
    const data = this.data;
    if (!data) return;
    const inverseRoot = this.root.matrixWorld.clone().invert();
    const bones = new Map<string, THREE.Matrix4>();
    const segments: THREE.Vector3[] = [];
    for (const [skeletonIndex, skeleton] of data.skeletons.entries()) {
      const positions = new Map<number, THREE.Vector3>();
      for (const bone of skeleton.bones) {
        const animated = this.rigs[skeletonIndex]?.byName.get(bone.name);
        const matrix = animated
          ? inverseRoot.clone().multiply(animated.matrixWorld)
          : bone.inverseBindTransform
            ? displayMatrix(inverseBindMatrix(bone.inverseBindTransform).invert())
            : undefined;
        if (!matrix) continue;
        bones.set(bone.name, matrix);
        positions.set(bone.index, new THREE.Vector3().setFromMatrixPosition(matrix));
      }
      for (const bone of skeleton.bones) {
        const a = positions.get(bone.index);
        const b = bone.parent === undefined ? undefined : positions.get(bone.parent);
        if (a && b) segments.push(a, b);
      }
    }
    for (const locator of data.locators) {
      let matrix: THREE.Matrix4;
      if (locator.transform?.length === 16) matrix = new THREE.Matrix4().fromArray(locator.transform);
      else
        matrix = new THREE.Matrix4().compose(
          new THREE.Vector3().fromArray(locator.position ?? [0, 0, 0]),
          new THREE.Quaternion().fromArray(locator.rotation?.length === 4 ? locator.rotation : [0, 0, 0, 1]),
          new THREE.Vector3(1, 1, 1)
        );
      matrix = displayMatrix(matrix);
      if (locator.parent) {
        const parent = bones.get(locator.parent);
        if (!parent) continue;
        matrix = parent.clone().multiply(matrix);
      }
      const position = new THREE.Vector3().setFromMatrixPosition(matrix);
      for (let axis = 0; axis < 3; axis++) {
        const offset = new THREE.Vector3().setComponent(axis, this.overlaySize * 0.012);
        segments.push(position.clone().sub(offset), position.clone().add(offset));
      }
    }
    if (!this.overlayLines) {
      this.overlayLines = new THREE.LineSegments(
        new THREE.BufferGeometry(),
        new THREE.LineBasicMaterial({ color: 0xf0c875, depthTest: false })
      );
      this.overlayLines.renderOrder = 10;
      this.overlay.add(this.overlayLines);
    }
    this.overlayLines.geometry.dispose();
    this.overlayLines.geometry = new THREE.BufferGeometry().setFromPoints(segments);
  }

  setTime(seconds: number): void {
    this.particles?.setTime(seconds);
    if (this.particles) {
      if (!this.framed && !this.particles.bounds.isEmpty()) this.fit();
      this.onFrameStatus(
        this.particles.visibleCount ? "" : "No particles at this time. Play or move the timeline."
      );
    }
    for (const rig of this.rigs) rig?.pose(this.data?.animation, seconds, this.boneNames);
    this.root.updateMatrixWorld(true);
    if (this.settings?.bones) this.updateSkeletons();
    this.render();
  }

  configure(settings: ViewSettings): void {
    this.settings = settings;
    this.renderer.setClearColor(settings.background);
    this.axes.visible = this.box.visible = settings.axes;
    this.overlay.visible = settings.bones;
    if (settings.bones) this.updateSkeletons();
    this.clip.constant = this.bounds.min.x + ((this.bounds.max.x - this.bounds.min.x) * settings.clip) / 100;
    this.particles?.setClip(settings.clipEnabled ? [this.clip] : []);
    for (const [id, mesh] of this.meshes) {
      mesh.visible = mesh.userData.lod === settings.lod && !this.hidden.has(id);
      const material = mesh.material;
      material.side = settings.backfaces ? THREE.DoubleSide : THREE.FrontSide;
      material.wireframe = settings.mode === "wireframe";
      material.map =
        settings.mode === "checker"
          ? this.checker
          : settings.mode === "lit"
            ? ((mesh.userData.texture as THREE.Texture | undefined) ?? null)
            : null;
      material.color.set(material.map ? 0xffffff : 0xc5c9cc);
      material.clippingPlanes = settings.clipEnabled ? [this.clip] : [];
      material.needsUpdate = true;
    }
    this.render();
  }

  setVisible(id: string, visible: boolean): void {
    if (visible) this.hidden.delete(id);
    else this.hidden.add(id);
    if (this.settings) this.configure(this.settings);
  }

  isVisible(id: string): boolean {
    return !this.hidden.has(id);
  }

  select(id?: string): void {
    this.selected = id;
    for (const [partId, mesh] of this.meshes) mesh.material.emissive.set(partId === id ? 0x152432 : 0x000000);
    this.render();
  }

  fit(): void {
    this.resize();
    this.bounds.makeEmpty();
    for (const mesh of this.meshes.values()) {
      if (mesh instanceof THREE.SkinnedMesh) mesh.computeBoundingBox();
      this.bounds.expandByObject(mesh);
    }
    if (this.particles) this.bounds.union(this.particles.bounds);
    if (this.bounds.isEmpty()) return;
    this.framed = true;
    const center = this.bounds.getCenter(new THREE.Vector3());
    const radius = Math.max(this.bounds.getSize(new THREE.Vector3()).length() / 2, 0.0001);
    const distance =
      radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2)) / Math.min(this.camera.aspect, 1);
    this.camera.near = Math.max(distance / 10000, 0.000001);
    this.camera.far = distance * 1000;
    this.controls.minDistance = radius * 0.005;
    this.controls.maxDistance = distance * 100;
    this.camera.position
      .copy(center)
      .add(
        (this.particles
          ? new THREE.Vector3(0, 0, 1)
          : new THREE.Vector3(0.8, 0.45, 1).normalize()
        ).multiplyScalar(distance)
      );
    this.controls.target.copy(center);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.render();
    this.onCamera(this.cameraState());
  }

  cameraState(): CameraState {
    return {
      position: this.camera.position.toArray(),
      target: this.controls.target.toArray(),
      near: this.camera.near,
      far: this.camera.far,
    };
  }

  syncCamera(state: CameraState): void {
    this.syncing = true;
    this.camera.position.fromArray(state.position);
    this.controls.target.fromArray(state.target);
    this.camera.near = state.near;
    this.camera.far = state.far;
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.syncing = false;
    this.render();
  }

  render(): void {
    this.particles?.update(this.camera);
    this.renderer.render(this.scene, this.camera);
  }

  clear(): void {
    this.revision++;
    this.data = undefined;
    this.particles?.dispose();
    this.particles = undefined;
    for (const rig of this.rigs) rig?.dispose();
    this.rigs.length = 0;
    this.boneNames = [];
    for (const mesh of this.meshes.values()) {
      mesh.geometry.dispose();
      mesh.material.dispose();
      this.root.remove(mesh);
    }
    this.meshes.clear();
    for (const texture of this.textures.values()) texture.dispose();
    this.textures.clear();
    this.overlay.traverse((object) => {
      if (object instanceof THREE.LineSegments) {
        object.geometry.dispose();
        object.material.dispose();
      }
    });
    this.overlay.clear();
    this.overlayLines = undefined;
    this.bounds.makeEmpty();
    this.box.visible = this.axes.visible = false;
    this.render();
  }

  dispose(): void {
    this.clear();
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.checker.dispose();
    this.axes.geometry.dispose();
    this.box.geometry.dispose();
    for (const helper of [this.axes, this.box]) {
      const materials = Array.isArray(helper.material) ? helper.material : [helper.material];
      for (const material of materials) material.dispose();
    }
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
