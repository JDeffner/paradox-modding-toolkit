import * as THREE from "three";
import {
  sampleParticlePreview,
  type ParticleInstance,
  type ParticlePreviewEffect,
} from "@px-lsp/protocol/particlePreview";

interface Batch {
  mesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  colors: THREE.InstancedBufferAttribute;
  atlas: THREE.InstancedBufferAttribute;
  emissive: THREE.InstancedBufferAttribute;
  texture: THREE.Texture;
}

/** One draw per texture. Positions remain deterministic when the timeline seeks backwards. */
export class ParticleLayer {
  readonly group = new THREE.Group();
  readonly bounds = new THREE.Box3();
  private readonly batches = new Map<number, Batch>();
  private instances: ParticleInstance[] = [];
  private disposed = false;
  private readonly warned = new Set<string>();

  get visibleCount(): number {
    return this.instances.filter((particle) => this.batches.has(particle.textureIndex)).length;
  }

  constructor(
    readonly effect: ParticlePreviewEffect,
    private readonly report: (message: string) => void,
    ready: () => void
  ) {
    effect.textures.forEach((resource, index) => {
      if (!resource.imageUri) return;
      const texture = new THREE.TextureLoader().load(
        resource.imageUri,
        () => {
          if (!this.disposed) ready();
        },
        undefined,
        () => {
          if (!this.disposed) report(`Could not display particle texture: ${resource.reference}`);
        }
      );
      texture.flipY = false;
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      const geometry = new THREE.PlaneGeometry(1, 1);
      const colors = new THREE.InstancedBufferAttribute(new Float32Array(effect.maxParticles * 4), 4);
      const atlas = new THREE.InstancedBufferAttribute(new Float32Array(effect.maxParticles * 4), 4);
      const emissive = new THREE.InstancedBufferAttribute(new Float32Array(effect.maxParticles), 1);
      geometry.setAttribute("particleColor", colors);
      geometry.setAttribute("particleAtlas", atlas);
      geometry.setAttribute("particleEmissive", emissive);
      const material = new THREE.ShaderMaterial({
        uniforms: { particleMap: { value: texture } },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        clipping: true,
        vertexShader: `
          attribute vec4 particleColor;
          attribute vec4 particleAtlas;
          attribute float particleEmissive;
          varying vec4 tint;
          varying vec2 textureUV;
          varying float emissive;
          #include <clipping_planes_pars_vertex>
          void main() {
            tint = particleColor;
            emissive = particleEmissive;
            textureUV = vec2(uv.x, 1.0 - uv.y) * particleAtlas.xy + particleAtlas.zw;
            vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
            gl_Position = projectionMatrix * mvPosition;
            #include <clipping_planes_vertex>
          }`,
        fragmentShader: `
          uniform sampler2D particleMap;
          varying vec4 tint;
          varying vec2 textureUV;
          varying float emissive;
          #include <clipping_planes_pars_fragment>
          void main() {
            #include <clipping_planes_fragment>
            vec4 color = texture2D(particleMap, textureUV) * tint;
            if (color.a < 0.00001) discard;
            if (emissive < 0.5) color.rgb = clamp(color.rgb, 0.0, 1.0);
            color.rgb *= color.a;
            gl_FragColor = color;
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      });
      const mesh = new THREE.InstancedMesh(geometry, material, effect.maxParticles);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.batches.set(index, { mesh, colors, atlas, emissive, texture });
      this.group.add(mesh);
    });
  }

  setTime(time: number): void {
    const frame = sampleParticlePreview(this.effect, time);
    this.instances = frame.particles;
    for (const warning of frame.warnings)
      if (!this.warned.has(warning.message)) {
        this.warned.add(warning.message);
        this.report(warning.message);
      }
    this.bounds.makeEmpty();
    for (const particle of this.instances) {
      const radius = Math.hypot(...particle.size) / 2;
      const center = new THREE.Vector3(particle.position[0], particle.position[1], -particle.position[2]);
      this.bounds.expandByPoint(center.clone().addScalar(radius));
      this.bounds.expandByPoint(center.clone().addScalar(-radius));
    }
  }

  update(camera: THREE.Camera): void {
    for (const batch of this.batches.values()) batch.mesh.count = 0;
    const cameraRotation = camera.getWorldQuaternion(new THREE.Quaternion());
    const cameraPosition = camera.getWorldPosition(new THREE.Vector3());
    for (const particle of this.instances) {
      const batch = this.batches.get(particle.textureIndex);
      if (!batch) continue;
      const index = batch.mesh.count++;
      const position = new THREE.Vector3(particle.position[0], particle.position[1], -particle.position[2]);
      const orientation = particle.orientation ?? [0, 0, 0, 1];
      const rotation = new THREE.Quaternion(-orientation[0], -orientation[1], orientation[2], orientation[3]);
      if (particle.billboard) {
        if (particle.billboardAxis?.some((component) => component !== 0)) {
          const up = new THREE.Vector3(
            particle.billboardAxis[0],
            particle.billboardAxis[1],
            -particle.billboardAxis[2]
          ).normalize();
          const forward = cameraPosition.clone().sub(position).normalize();
          const right = new THREE.Vector3().crossVectors(up, forward).normalize();
          if (right.lengthSq() > 0)
            rotation.premultiply(
              new THREE.Quaternion().setFromRotationMatrix(
                new THREE.Matrix4().makeBasis(right, up, new THREE.Vector3().crossVectors(right, up))
              )
            );
        } else rotation.premultiply(cameraRotation);
      }
      batch.mesh.setMatrixAt(
        index,
        new THREE.Matrix4().compose(
          position,
          rotation,
          new THREE.Vector3(particle.size[0], particle.size[1], 1)
        )
      );
      batch.colors.setXYZW(index, ...particle.color);
      batch.emissive.setX(index, particle.emissive ? 1 : 0);
      const columns = particle.columns ?? 1;
      const rows = particle.rows ?? 1;
      const frame = particle.frame ?? 0;
      batch.atlas.setXYZW(
        index,
        1 / columns,
        1 / rows,
        (frame % columns) / columns,
        Math.floor(frame / columns) / rows
      );
    }
    for (const batch of this.batches.values()) {
      batch.mesh.instanceMatrix.needsUpdate = true;
      batch.colors.needsUpdate = batch.atlas.needsUpdate = batch.emissive.needsUpdate = true;
    }
  }

  setClip(planes: THREE.Plane[]): void {
    for (const batch of this.batches.values()) {
      batch.mesh.material.clippingPlanes = planes;
      batch.mesh.material.needsUpdate = true;
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const batch of this.batches.values()) {
      batch.mesh.geometry.dispose();
      batch.mesh.material.dispose();
      batch.texture.dispose();
      batch.mesh.dispose();
    }
    this.group.removeFromParent();
    this.batches.clear();
  }
}
