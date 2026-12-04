import { memo, useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import type { EnvironmentMode, QualityPreset } from '@/types'
import { ENV_COLORS } from '@/digital-twin/palette'
import { LAYOUT } from '@/simulation/layout'
import { shipPose } from '@/simulation/model'
import { simClock } from '@/simulation/loop'
import { usePortStore } from '@/store/usePortStore'

/**
 * Port ocean.
 *
 * Long swell is displaced on the vertex grid (wavelengths are kept well above
 * the grid spacing so the surface cannot alias), short chop is added per pixel
 * as a normal perturbation, and hull wakes are unrolled per vessel from the
 * simulation clock. Everything operational (wake positions and directions) is
 * read from `simClock`/`shipPose`, so pausing freezes the wakes with the ships;
 * only the wave phase keeps breathing, which is ambient by design.
 */

interface WaveSpec {
  /** Amplitude, metres. */
  amp: number
  /** Wavelength, metres — must stay ≥ ~5× the grid spacing. */
  length: number
  /** Unit travel direction in the XZ plane. */
  dir: [number, number]
  /** Angular speed, radians per second of ambient water time. */
  speed: number
}

const WAVES: WaveSpec[] = [
  { amp: 1.5, length: 380, dir: [0.83, 0.56], speed: 0.3 },
  { amp: 0.95, length: 240, dir: [0.32, -0.95], speed: 0.44 },
  { amp: 0.5, length: 165, dir: [-0.62, 0.78], speed: 0.62 },
  { amp: 0.26, length: 118, dir: [0.95, -0.31], speed: 0.85 },
]

const PRESET: Record<
  QualityPreset,
  { segments: number; waves: number; detail: number; wakes: number; swell: number }
> = {
  high: { segments: 168, waves: 4, detail: 1, wakes: 6, swell: 1 },
  medium: { segments: 112, waves: 3, detail: 0.6, wakes: 4, swell: 0.92 },
  low: { segments: 64, waves: 2, detail: 0, wakes: 0, swell: 0.8 },
}

const SHORE_X = LAYOUT.quayHalfLength
const BREAKWATER = { x0: -760, x1: -290, z: -168 }

/** Deterministic GLSL float literal. */
const n = (value: number) => value.toFixed(5)

function waveBlocks(count: number) {
  return WAVES.slice(0, count)
    .map((wave, i) => {
      const k = (2 * Math.PI) / wave.length
      const len = Math.hypot(wave.dir[0], wave.dir[1]) || 1
      return `
    {
      vec2 d${i} = vec2(${n(wave.dir[0] / len)}, ${n(wave.dir[1] / len)});
      float ph${i} = dot(p, d${i}) * ${n(k)} - uTime * ${n(wave.speed)};
      h += sin(ph${i}) * ${n(wave.amp)} * atten;
      g += d${i} * (cos(ph${i}) * ${n(wave.amp * k)} * atten);
    }`
    })
    .join('\n')
}

function wakeHeightBlocks(count: number) {
  return Array.from({ length: count })
    .map(
      (_, i) => `
    {
      float ws = uWakeS[${i}];
      if (ws > 0.001) {
        vec2 rel = p - uWakeA[${i}].xy;
        vec2 dir = uWakeA[${i}].zw;
        float along = dot(rel, dir);
        float across = dot(rel, vec2(-dir.y, dir.x));
        float behind = max(0.0, -along);
        float spread = 9.0 + behind * 0.2;
        float fall = (1.0 - smoothstep(0.0, 190.0, behind)) *
                     (1.0 - smoothstep(0.0, spread, abs(across)));
        float phase = behind * 0.3 - uTime * 2.6;
        h += sin(phase) * 0.42 * fall * ws;
        g -= dir * (cos(phase) * 0.126 * fall * ws);
      }
    }`,
    )
    .join('\n')
}

function wakeFoamBlocks(count: number) {
  return Array.from({ length: count })
    .map(
      (_, i) => `
  {
    float ws = uWakeS[${i}];
    if (ws > 0.001) {
      vec2 rel = vWorldPos.xz - uWakeA[${i}].xy;
      vec2 dir = uWakeA[${i}].zw;
      float along = dot(rel, dir);
      float across = dot(rel, vec2(-dir.y, dir.x));
      float behind = max(0.0, -along);
      float spread = 8.0 + behind * 0.26;
      float fall = (1.0 - smoothstep(0.0, 170.0, behind)) *
                   (1.0 - smoothstep(0.0, spread, abs(across)));
      float bands = 0.45 + 0.55 * sin(behind * 0.26 - uTime * 2.3);
      wakeFoam += fall * ws * bands;
    }
  }`,
    )
    .join('\n')
}

/** GLSL for one quality preset. */
function buildShaders(quality: QualityPreset) {
  const preset = PRESET[quality]
  const maxWakes = Math.max(1, preset.wakes)

  const vertexShader = /* glsl */ `
    #define WAKES ${maxWakes}
    uniform float uTime;
    uniform float uSwell;
    uniform vec4 uWakeA[WAKES];
    uniform float uWakeS[WAKES];

    varying vec3 vWorldPos;
    varying vec3 vNormalW;
    varying float vShore;
    varying float vShoreDist;
    varying float vBreakwater;
    varying float vCrest;

    void main() {
      vec2 p = position.xz;

      // Distance to the quay wall / land edge, and to the breakwater crest.
      // p is position.xz, so p.y carries world z.
      float shore = length(vec2(max(abs(p.x) - ${n(SHORE_X)}, 0.0), p.y));
      float bw = length(vec2(
        clamp(p.x, ${n(BREAKWATER.x0)}, ${n(BREAKWATER.x1)}) - p.x,
        ${n(BREAKWATER.z)} - p.y
      ));

      // Waves flatten into the wall so the water never cuts the concrete face.
      float atten = smoothstep(4.0, 58.0, shore) * uSwell;

      float h = 0.0;
      vec2 g = vec2(0.0);
      ${waveBlocks(preset.waves)}

      // Lapping at the wall.
      float lap = 1.0 - smoothstep(0.0, 38.0, shore);
      h += sin(shore * 0.5 - uTime * 1.15) * 0.1 * lap;

      ${wakeHeightBlocks(preset.wakes)}

      vec3 transformed = vec3(position.x, position.y + h, position.z);
      vec4 worldPos = modelMatrix * vec4(transformed, 1.0);

      vWorldPos = worldPos.xyz;
      vNormalW = normalize(mat3(modelMatrix) * normalize(vec3(-g.x, 1.0, -g.y)));
      vShore = max(
        1.0 - smoothstep(10.0, 430.0, shore),
        1.0 - smoothstep(18.0, 130.0, bw)
      );
      vShoreDist = shore;
      vBreakwater = 1.0 - smoothstep(14.0, 110.0, bw);
      // Only the very top of a crest can carry white water, otherwise the
      // whole swell field turns milky.
      vCrest = clamp((h - 1.7) / 1.1, 0.0, 1.0);

      gl_Position = projectionMatrix * viewMatrix * worldPos;
    }
  `

  const fragmentShader = /* glsl */ `
    #define WAKES ${maxWakes}
    uniform float uTime;
    uniform float uDetail;
    uniform float uFogDensity;
    uniform float uNight;
    uniform float uBodyGain;
    uniform float uSkyGain;
    uniform float uSpecStrength;
    uniform vec3 uDeep;
    uniform vec3 uShallow;
    uniform vec3 uHorizon;
    uniform vec3 uZenith;
    uniform vec3 uGlow;
    uniform vec3 uLightDir;
    uniform vec3 uSpec;
    uniform vec3 uFoam;
    uniform vec4 uWakeA[WAKES];
    uniform float uWakeS[WAKES];

    varying vec3 vWorldPos;
    varying vec3 vNormalW;
    varying float vShore;
    varying float vShoreDist;
    varying float vBreakwater;
    varying float vCrest;

    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    void main() {
      vec3 V = normalize(cameraPosition - vWorldPos);
      vec3 N = normalize(vNormalW);
      float dist = length(cameraPosition - vWorldPos);

      // Short chop: per-pixel normal detail, faded with distance so the far
      // water does not shimmer.
      vec2 dg = vec2(0.0);
      if (uDetail > 0.0) {
        vec2 p = vWorldPos.xz;
        float fade = 1.0 - smoothstep(220.0, 900.0, dist);
        dg += vec2(0.82, 0.57) * cos(dot(p, vec2(0.82, 0.57)) * 1.9 - uTime * 2.6) * 0.1;
        dg += vec2(-0.44, 0.9) * cos(dot(p, vec2(-0.44, 0.9)) * 3.1 - uTime * 3.5) * 0.05;
        dg += vec2(0.51, -0.86) * cos(dot(p, vec2(0.51, -0.86)) * 0.86 - uTime * 1.5) * 0.08;
        dg *= fade * uDetail;
        N = normalize(vec3(N.x - dg.x, N.y * 1.5, N.z - dg.y));
      }

      float fres = 0.02 + 0.98 * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);

      // Analytical sky reflection (matches the sky dome gradient + horizon glow).
      vec3 R = reflect(-V, N);
      float ry = clamp(R.y, 0.0, 1.0);
      vec3 sky = mix(uHorizon, uZenith, pow(ry, 0.62)) * uSkyGain;
      float sunDot = max(dot(R, uLightDir), 0.0);
      sky += uGlow * pow(sunDot, 24.0) * 0.7;
      sky += uGlow * exp(-pow((R.y - 0.01) * 16.0, 2.0)) * 0.12;

      // Water body: deep offshore, lighter over the shallows along the wall and
      // over a slow seabed variation so the surface is not one flat tone.
      float seabed = 0.5 + 0.5 * sin(vWorldPos.x * 0.0068 + vWorldPos.z * 0.0053);
      float shallowMix = clamp(vShore * 0.85 + seabed * 0.06, 0.0, 1.0);
      vec3 body = mix(uDeep, uShallow, pow(shallowMix, 0.8)) * uBodyGain;
      body += uShallow * clamp(vCrest, 0.0, 1.0) * 0.1 * uBodyGain;
      body += uHorizon * 0.05;

      // Wave faces turned towards the light are brighter, so swell reads as
      // relief on the surface and not only as a specular streak.
      float ndl = max(dot(N, uLightDir), 0.0);
      body *= 0.6 + 0.6 * ndl;

      vec3 col = mix(body, sky, clamp(fres * 1.1, 0.0, 0.9));

      // Specular: a tight glint plus near-field glitter. The broad lobe is kept
      // small so the surface cannot break into large bright patches.
      vec3 H = normalize(uLightDir + V);
      float ndh = max(dot(N, H), 0.0);
      float glint = pow(ndh, 2200.0) * 1.1 + pow(ndh, 90.0) * 0.022;
      col += uSpec * glint * uSpecStrength;
      float sparkle = pow(ndh, 3000.0) * hash21(floor(vWorldPos.xz * 2.6)) *
                      (1.0 - smoothstep(150.0, 520.0, dist));
      col += uSpec * sparkle * uSpecStrength * 0.9;

      // Warm floodlight reflection on the water beside the quay (night only).
      col += vec3(1.0, 0.64, 0.3) * pow(vShore, 2.2) * fres * uNight * 0.5;

      // Foam: crests, wall wash, breakwater wash, hull wakes. Faded with
      // distance so ripple-scale detail cannot alias into far-field streaks.
      float foamFade = 1.0 - smoothstep(220.0, 1100.0, dist);
      float foam = 0.0;
      foam += smoothstep(0.45, 1.0, vCrest) * (0.24 + 0.26 * hash21(floor(vWorldPos.xz * 0.9))) * foamFade;
      foam += (1.0 - smoothstep(2.0, 22.0, vShoreDist)) *
              (0.22 + 0.22 * hash21(floor(vWorldPos.xz * 0.33))) * 0.42;
      foam += smoothstep(0.3, 1.0, vBreakwater) *
              (0.24 + 0.18 * sin(uTime * 0.9 + vWorldPos.z * 0.06)) * 0.5 * foamFade;

      float wakeFoam = 0.0;
      ${wakeFoamBlocks(preset.wakes)}
      foam += clamp(wakeFoam, 0.0, 1.0) * 0.45;

      foam *= 0.8 + 0.2 * hash21(floor(vWorldPos.xz * 1.3));
      col = mix(col, uFoam, clamp(foam, 0.0, 0.8));

      // Atmospheric depth, matching the scene's exponential fog.
      float fog = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
      col = mix(col, uHorizon, clamp(fog, 0.0, 0.9));

      gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `

  return { vertexShader, fragmentShader, maxWakes }
}

/** Direction towards the moon (night) or sun (day) used for specular glints. */
function lightDir(mode: EnvironmentMode) {
  const v = mode === 'night' ? new THREE.Vector3(-0.42, 0.72, 0.55) : new THREE.Vector3(0.5, 0.75, 0.4)
  return v.normalize()
}

export const Ocean = memo(function Ocean({ mode, quality }: { mode: EnvironmentMode; quality: QualityPreset }) {
  const colors = ENV_COLORS[mode]
  const preset = PRESET[quality]
  const materialRef = useRef<THREE.ShaderMaterial>(null)

  const geometry = useMemo(() => {
    const geo = new THREE.PlaneGeometry(3200, 3200, preset.segments, preset.segments)
    geo.rotateX(-Math.PI / 2)
    // Centred slightly offshore, baked into the geometry so local XZ equals
    // world XZ and the shader's shoreline maths stays exact.
    geo.translate(0, 0, -60)
    return geo
  }, [preset.segments])

  useEffect(() => () => geometry.dispose(), [geometry])

  const { vertexShader, fragmentShader, maxWakes } = useMemo(
    () => buildShaders(quality),
    [quality],
  )

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uSwell: { value: preset.swell },
      uDetail: { value: preset.detail },
      uDeep: { value: new THREE.Color(colors.waterDeep) },
      uShallow: { value: new THREE.Color(colors.waterShallow) },
      uHorizon: { value: new THREE.Color(colors.skyHorizon) },
      uZenith: { value: new THREE.Color(colors.skyTop) },
      uGlow: { value: new THREE.Color(colors.skyGlow) },
      uFoam: { value: new THREE.Color(mode === 'night' ? '#5d7f8f' : '#dfeaf0') },
      uSpec: { value: new THREE.Color(mode === 'night' ? '#b8d4ee' : '#fff4e0') },
      uSpecStrength: { value: mode === 'night' ? 0.85 : 1.1 },
      uBodyGain: { value: mode === 'night' ? 2.4 : 1.0 },
      uSkyGain: { value: mode === 'night' ? 1 : 0.45 },
      uNight: { value: mode === 'night' ? 1 : 0 },
      uFogDensity: { value: colors.fogDensity },
      uLightDir: { value: lightDir(mode) },
      uWakeA: { value: Array.from({ length: maxWakes }, () => new THREE.Vector4()) },
      uWakeS: { value: new Array<number>(maxWakes).fill(0) },
    }),
    [colors, mode, preset, maxWakes],
  )

  useFrame((_, delta) => {
    const material = materialRef.current
    if (!material) return

    // Ambient phase only — unaffected by pause, as documented.
    material.uniforms.uTime.value += Math.min(delta, 0.05) * 1.15

    if (!preset.wakes) return

    const state = usePortStore.getState()
    const t = simClock.t
    const anchors = material.uniforms.uWakeA.value as THREE.Vector4[]
    const strengths = material.uniforms.uWakeS.value as number[]

    let used = 0
    for (const ship of state.ships) {
      if (used >= preset.wakes) break
      const pose = shipPose(ship, t)
      if (pose.z > -8) continue

      const previous = shipPose(ship, t - 1.5)
      const dx = pose.x - previous.x
      const dz = pose.z - previous.z
      const travel = Math.hypot(dx, dz)
      const moving = travel > 0.06

      anchors[used].set(
        pose.x,
        pose.z,
        moving ? dx / travel : Math.cos(pose.heading),
        moving ? dz / travel : -Math.sin(pose.heading),
      )
      // A berthed hull still stirs the water; a moving hull trails a wake.
      strengths[used] = moving ? Math.min(1, travel / 3.2) : 0.22
      used += 1
    }

    for (let i = used; i < preset.wakes; i += 1) strengths[i] = 0
  })

  return (
    <mesh geometry={geometry} frustumCulled={false}>
      <shaderMaterial
        key={`${quality}-${mode}`}
        ref={materialRef}
        uniforms={uniforms}
        vertexShader={vertexShader}
        fragmentShader={fragmentShader}
      />
    </mesh>
  )
})
