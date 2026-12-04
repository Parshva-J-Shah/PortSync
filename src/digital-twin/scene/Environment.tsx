import { memo, useEffect, useMemo } from 'react'
import { Stars } from '@react-three/drei'
import * as THREE from 'three'
import type { EnvironmentMode, QualityPreset } from '@/types'
import { ENV_COLORS } from '@/digital-twin/palette'

function SkyDome({ mode }: { mode: EnvironmentMode }) {
  const colors = ENV_COLORS[mode]
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uTop: { value: new THREE.Color(colors.skyTop) },
          uHorizon: { value: new THREE.Color(colors.skyHorizon) },
          uGlow: { value: new THREE.Color(colors.skyGlow) },
          uNight: { value: colors.night },
        },
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uTop;
          uniform vec3 uHorizon;
          uniform vec3 uGlow;
          uniform float uNight;
          varying vec3 vDir;
          void main() {
            float h = clamp(vDir.y, -1.0, 1.0);
            vec3 col = mix(uHorizon, uTop, smoothstep(-0.02, 0.72, h));
            float glow = exp(-pow((h - 0.015) * 12.0, 2.0));
            col += uGlow * glow * (0.35 + uNight * 0.55);
            float horizonBand = smoothstep(0.16, -0.06, h) * (1.0 - smoothstep(-0.05, -0.5, h));
            col = mix(col, uHorizon * 1.12, horizonBand * 0.35);
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      }),
    [colors],
  )

  useEffect(() => () => material.dispose(), [material])

  return (
    <mesh scale={[1800, 1800, 1800]} renderOrder={-1} frustumCulled={false}>
      <sphereGeometry args={[1, 32, 18]} />
      <primitive object={material} attach="material" />
    </mesh>
  )
}

export const PortEnvironment = memo(function PortEnvironment({
  mode,
  quality,
}: {
  mode: EnvironmentMode
  quality: QualityPreset
}) {
  const colors = ENV_COLORS[mode]
  const shadows = quality === 'high'
  const sunPosition: [number, number, number] =
    mode === 'night' ? [-260, 300, -210] : [240, 360, 190]

  return (
    <>
      <color attach="background" args={[colors.background]} />
      <fogExp2 attach="fog" args={[colors.fog, colors.fogDensity]} />
      <SkyDome mode={mode} />

      <ambientLight color={colors.ambient} intensity={colors.ambientIntensity} />
      <hemisphereLight
        color={colors.hemiSky}
        groundColor={colors.hemiGround}
        intensity={colors.hemiIntensity}
      />

      <directionalLight
        position={sunPosition}
        color={colors.sun}
        intensity={colors.sunIntensity}
        castShadow={shadows}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
        shadow-camera-left={-460}
        shadow-camera-right={460}
        shadow-camera-top={420}
        shadow-camera-bottom={-420}
        shadow-camera-near={40}
        shadow-camera-far={1200}
        shadow-bias={-0.0006}
        shadow-normalBias={0.6}
      />

      {/* Cool rim light from the water side — reads as moonlight on steel */}
      <directionalLight
        position={[180, 120, -420]}
        color={mode === 'night' ? '#1f6b8a' : '#bcd7e4'}
        intensity={mode === 'night' ? 0.5 : 0.55}
      />

      {mode === 'night' ? (
        <>
          <Stars radius={1100} depth={140} count={quality === 'low' ? 400 : 1400} factor={9} saturation={0} fade speed={0.25} />
          <pointLight position={[-240, 26, 22]} color="#ffd6a0" intensity={420} distance={190} decay={2} />
          <pointLight position={[80, 26, 22]} color="#ffd6a0" intensity={420} distance={190} decay={2} />
          <pointLight position={[250, 26, 22]} color="#9fd8ff" intensity={360} distance={180} decay={2} />
        </>
      ) : null}
    </>
  )
})
