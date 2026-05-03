/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { PictureInPicture, Maximize, Minimize } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

const vsSource = `
  attribute vec4 aVertexPosition;
  attribute vec4 aVertexColor;
  attribute vec3 aVertexNormal;
  
  uniform mat4 uModelViewMatrix;
  uniform mat4 uProjectionMatrix;
  uniform mat4 uNormalMatrix;
  uniform mat4 uModelMatrix;
  uniform mat4 uLightSpaceMatrix;
  
  varying lowp vec4 vColor;
  varying highp vec3 vNormal;
  varying highp vec3 vSurfacePosition;
  varying highp vec3 vLocalPosition;
  varying highp vec4 vFragPosLightSpace;

  void main(void) {
    gl_Position = uProjectionMatrix * uModelViewMatrix * aVertexPosition;
    vColor = aVertexColor;
    
    // Transform normal
    vNormal = (uNormalMatrix * vec4(aVertexNormal, 0.0)).xyz;
    
    // Compute world position
    vSurfacePosition = (uModelMatrix * aVertexPosition).xyz;
    
    // Local coords for shaders
    vLocalPosition = aVertexPosition.xyz;

    vFragPosLightSpace = uLightSpaceMatrix * vec4(vSurfacePosition, 1.0);
  }
`;

const fsSource = `
  precision highp float;
  varying lowp vec4 vColor;
  varying highp vec3 vNormal;
  varying highp vec3 vSurfacePosition;
  varying highp vec3 vLocalPosition;
  varying highp vec4 vFragPosLightSpace;
  
  uniform vec3 uLightDirection;
  uniform float uLightLumens;
  uniform float uIsPlatform;

  uniform vec4 uOverrideColor;
  uniform float uIsScreen;
  uniform float uIsButton;
  uniform float uIsOn;
  uniform float uChannel;
  uniform float uTime;
  uniform sampler2D uShadowMap;
  uniform sampler2D uScreenTex;

  float rand(vec2 co){
      return fract(sin(dot(co, vec2(12.9898, 78.233))) * 43758.5453);
  }

  // Organic looping fluid noise for plasma effect
  float getPlasma(vec2 pos, float time) {
      float v = 0.0;
      v += sin((pos.x * 10.0 + time));
      v += sin((pos.y * 10.0 + time) / 2.0);
      v += sin((pos.x * 10.0 + pos.y * 10.0 + time) / 2.0);
      vec2 c = pos + vec2(sin(time / 3.0), cos(time / 2.0));
      v += sin(length(c) * 15.0 + time);
      return v * 0.25 + 0.5;
  }
  
  // Fast 1D noise for mountains
  float mtnHeight(float x) {
      float h = 0.0;
      float a = 0.5;
      for (int i = 0; i < 4; i++) {
          h += a * sin(x);
          x = x * 2.3 + 1.234;
          a *= 0.5;
      }
      return h;
  }

  // Shadow calculation using PCF
  float shadowFactor(vec4 fragPosLightSpace, vec3 normal, vec3 lightDir) {
      vec3 projCoords = fragPosLightSpace.xyz / fragPosLightSpace.w;
      projCoords = projCoords * 0.5 + 0.5;
      
      if(projCoords.z > 1.0) return 1.0;
      if(projCoords.x < 0.0 || projCoords.x > 1.0 || projCoords.y < 0.0 || projCoords.y > 1.0) return 1.0;
      
      float currentDepth = projCoords.z;
      
      float bias = max(0.005 * (1.0 - dot(normal, lightDir)), 0.001);
      
      float shadow = 0.0;
      vec2 texelSize = 1.0 / vec2(1024.0, 1024.0);
      
      // 4-tap PCF for better performance
      vec2 offsets[4];
      offsets[0] = vec2(-1.0, -1.0);
      offsets[1] = vec2( 1.0, -1.0);
      offsets[2] = vec2(-1.0,  1.0);
      offsets[3] = vec2( 1.0,  1.0);
      
      for(int i = 0; i < 4; ++i) {
          float pcfDepth = texture2D(uShadowMap, projCoords.xy + offsets[i] * texelSize).r; 
          shadow += currentDepth - bias > pcfDepth ? 0.15 : 1.0; 
      }
      shadow /= 4.0;
      
      return shadow;
  }

  void main(void) {
    vec3 normal = normalize(vNormal);
    vec3 lightDir = normalize(uLightDirection);
    
    // Base intensity of the light
    float intensity = uLightLumens / 10000.0;
    
    // Lambertian diffuse
    float diffuse = max(dot(normal, lightDir), 0.0);
    
    // Evaluate shadow
    float sf = shadowFactor(vFragPosLightSpace, normal, lightDir);
    
    vec3 diffuseLight = intensity * diffuse * vec3(1.0, 0.98, 0.95) * sf;
    
    // Simulation of sky/bounce light (hemisphere light)
    vec3 skyColor = vec3(0.55, 0.75, 1.0) * intensity * 0.3; // Sky ambient
    vec3 bounceColor = vec3(0.25, 0.22, 0.2) * intensity * 0.2; // Bounce ambient
    
    float upFactor = normal.y * 0.5 + 0.5; // Map normal to 0..1
    vec3 ambientLight = mix(bounceColor, skyColor, upFactor);
    
    vec3 totalLight = ambientLight + diffuseLight;

    vec4 baseColor = uOverrideColor.a > 0.0 ? uOverrideColor : vColor;
    
    if (uIsScreen > 0.5) {
        if (uIsOn > 0.5) {
            float dist = gl_FragCoord.w > 0.0 ? (1.0 / gl_FragCoord.w) : 10.0;
            
            vec3 rawCol = vec3(0.0);
            
            // Skip expensive Trinitron subpixel evaluation entirely when far away
            vec3 channelMask = vec3(1.0);
            
            // Fade out subpixels based on pure distance to prevent aliasing/moire
            float totalMaskFade = smoothstep(1.5, 4.0, dist);
            
            if (totalMaskFade < 0.99) {
                // To further optimize and anti-alias the grid when moving slightly away, 
                // we calculate the subpixel pattern smoothly. 1920 pixels across.
                float subPixelX = vLocalPosition.x * 2880.0;
                float channel = mod(floor(subPixelX), 3.0);
                vec3 channelPattern = vec3(
                    (channel == 0.0) ? 1.0 : 0.0,
                    (channel == 1.0) ? 1.0 : 0.0,
                    (channel == 2.0) ? 1.0 : 0.0
                );
                float wire1 = abs(vLocalPosition.y - 0.3) < 0.002 ? 0.4 : 1.0;
                float wire2 = abs(vLocalPosition.y + 0.3) < 0.002 ? 0.4 : 1.0;
                
                // Add horizontal scanlines
                float scanline = clamp(abs(sin(vLocalPosition.y * 540.0 * 3.14159)) * 2.0, 0.0, 1.0);
                // Darken slightly less than black to maintain image brightness and realism
                scanline = mix(0.7, 1.0, scanline);
                
                // Dim the TV lines relative to focus and distance to prevent moiré
                channelMask = mix(channelPattern * wire1 * wire2 * scanline, vec3(1.0), totalMaskFade);
            }

            if (uChannel < 0.5) {
                // Channel 0: Plasma
                vec2 pR = vLocalPosition.xy;
                vec2 pG = vLocalPosition.xy + vec2(0.1, -0.05);
                vec2 pB = vLocalPosition.xy + vec2(-0.05, 0.1);
                
                float tR = uTime * 2.0;
                float tG = uTime * 2.2 + 2.09;
                float tB = uTime * 1.8 + 4.18;

                rawCol = vec3(getPlasma(pR, tR), getPlasma(pG, tG), getPlasma(pB, tB));
                rawCol = smoothstep(0.1, 0.9, rawCol);
            } else if (uChannel < 1.5) {
                // Channel 1: High Quality Procedural Nature
                vec2 p = vLocalPosition.xy * 2.0;
                
                // Sky gradient (day to sunset based on time)
                float timeCycle = sin(uTime * 0.1); 
                vec3 skyTop = mix(vec3(0.1, 0.4, 0.8), vec3(0.2, 0.1, 0.4), timeCycle * 0.5 + 0.5);
                vec3 skyBot = mix(vec3(0.6, 0.8, 0.9), vec3(0.8, 0.4, 0.2), timeCycle * 0.5 + 0.5);
                vec3 sky = mix(skyBot, skyTop, clamp(p.y + 0.5, 0.0, 1.0));
                
                // Moving sun
                vec2 sunPos = vec2(sin(uTime * 0.2) * 1.5, cos(uTime * 0.2) * 0.8 + 0.2);
                float sunDist = length(p - sunPos);
                
                // Sun body & glow
                vec3 sunCol = vec3(1.0, 0.95, 0.8) * smoothstep(0.3, 0.25, sunDist);
                sunCol += vec3(1.0, 0.6, 0.1) * smoothstep(0.8, 0.2, sunDist) * 0.6;
                vec3 col = sky + sunCol;

                // Clouds - use fast plasma instead of fbm
                float cloudTime = uTime * 0.05;
                float cld = getPlasma(p * 1.5 + vec2(cloudTime, 0.0), uTime * 0.1);
                float cloudMask = smoothstep(0.4, 0.7, cld) * smoothstep(-0.2, 0.5, p.y);
                vec3 cloudColor = mix(vec3(1.0), vec3(1.0, 0.8, 0.9), timeCycle * 0.5 + 0.5);
                col = mix(col, cloudColor, cloudMask * 0.8);

                // Mountains (multiple layers parallax)
                for (int i = 1; i <= 3; i++) {
                    float fi = float(i);
                    float xPos = p.x * max(1.0, 4.0 - fi) * 4.0 + uTime * 0.2 * (4.0 - fi) + fi * 50.0;
                    float height = mtnHeight(xPos + fi * 10.0) * 0.2 / fi - 0.1 - fi * 0.2;
                    float mtnMask = step(p.y, height);
                    
                    // Mountain color based on distance and height
                    vec3 mtnBase = mix(vec3(0.1, 0.15, 0.2), vec3(0.2, 0.3, 0.4), p.y - height + 0.5);
                    vec3 mtnCol = mix(mtnBase, skyBot, 1.0 - (1.0 / fi)); // atmospheric fog
                    
                    col = mix(col, mtnCol, mtnMask);
                }

                rawCol = col;
            } else if (uChannel < 2.5) {
                // Channel 2: News / Bible Library (Canvas Texture)
                vec2 uv = vec2(vLocalPosition.x * 0.5 + 0.5, vLocalPosition.y * -0.5 + 0.5);
                rawCol = texture2D(uScreenTex, uv).rgb;
            } else if (uChannel < 3.5) {
                // Channel 3: Coolant News (Liquid Data)
                vec2 p = vLocalPosition.xy;
                // Upward flowing blobs
                float fluid = getPlasma(vec2(p.x * 4.0, (p.y - uTime * 0.3) * 4.0), uTime * 0.8);
                float blobs = smoothstep(0.65, 0.75, fluid);
                // Grid overlay 
                float grid = (mod(p.x * 25.0, 1.0) < 0.05 || mod(p.y * 25.0 - uTime, 1.0) < 0.05) ? 0.3 : 0.0;
                
                vec3 baseGreen = vec3(0.0, 0.3, 0.1) * (1.0 + fluid * 0.5);
                vec3 blobGreen = vec3(0.2, 0.9, 0.3);
                
                rawCol = mix(baseGreen, blobGreen, blobs) + vec3(0.0, grid, 0.0);
                
                // Add some static interference to the coolant stream
                float noise = rand(p + uTime);
                rawCol += vec3(0.0, noise * 0.2, 0.0);
            } else if (uChannel < 4.5) {
                // Channel 4: Static Frame
                vec2 pSync = vLocalPosition.xy;
                // Frame tearing / sync issues
                float tear = step(0.95, sin(pSync.y * 10.0 + uTime * 5.0)) * 0.1;
                rawCol = vec3(rand(vec2(pSync.x + tear, pSync.y) + fract(uTime * 100.0)));
            } else {
                // Channel 5: AV No Signal / Input (Canvas Texture)
                vec2 uv = vec2(vLocalPosition.x * 0.5 + 0.5, vLocalPosition.y * -0.5 + 0.5);
                rawCol = texture2D(uScreenTex, uv).rgb;
            }
            
            baseColor = vec4(rawCol * channelMask, 1.0);
            
            // Emissive
            float emissiveBoost = 3.0;
            totalLight = vec3(emissiveBoost); // Emissive
        } else {
            baseColor = vec4(0.02, 0.02, 0.02, 1.0);
            totalLight *= 0.3; 
        }
    } else if (uIsButton > 0.5) {
        if (vNormal.z > 0.9) {
            vec2 uv = vLocalPosition.xy; 
            float dist = length(uv);
            float circle = (dist > 0.5 && dist < 0.7) ? 1.0 : 0.0;
            if (uv.y > 0.3 && abs(uv.x) < 0.3) circle = 0.0; // gap at the top
            
            float line = (abs(uv.x) < 0.15 && uv.y > 0.2 && uv.y < 0.8) ? 1.0 : 0.0;
            
            float v = max(circle, line);
            if (v > 0.5) {
                baseColor = uIsOn > 0.5 ? vec4(0.0, 1.0, 0.5, 1.0) : vec4(1.0, 0.2, 0.2, 1.0); 
                totalLight = vec3(2.0); // glowing
            } else {
                baseColor = vec4(0.1, 0.1, 0.12, 1.0); 
            }
        } else {
            baseColor = vec4(0.1, 0.1, 0.12, 1.0);
        }
    }
    
    // Tone mapping
    vec3 mapped = totalLight / (totalLight + vec3(1.0));
    
    // Gamma correction
    mapped = pow(mapped, vec3(1.0 / 2.2));
    
    gl_FragColor = vec4(baseColor.rgb * mapped, baseColor.a);
  }
`;

const shadowVsSource = `
  attribute vec4 aVertexPosition;
  uniform mat4 uLightSpaceMatrix;
  uniform mat4 uModelMatrix;
  void main(void) {
    gl_Position = uLightSpaceMatrix * uModelMatrix * aVertexPosition;
  }
`;

const shadowFsSource = `
  precision highp float;
  void main(void) {
     gl_FragColor = vec4(1.0);
  }
`;

function loadShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error('An error occurred compiling the shaders: ' + gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function initShaderProgram(gl: WebGLRenderingContext, vsSource: string, fsSource: string) {
  const vertexShader = loadShader(gl, gl.VERTEX_SHADER, vsSource);
  const fragmentShader = loadShader(gl, gl.FRAGMENT_SHADER, fsSource);
  if (!vertexShader || !fragmentShader) return null;

  const shaderProgram = gl.createProgram();
  if (!shaderProgram) return null;
  gl.attachShader(shaderProgram, vertexShader);
  gl.attachShader(shaderProgram, fragmentShader);
  gl.linkProgram(shaderProgram);

  if (!gl.getProgramParameter(shaderProgram, gl.LINK_STATUS)) {
    console.error('Unable to initialize the shader program: ' + gl.getProgramInfoLog(shaderProgram));
    return null;
  }
  return shaderProgram;
}

// 4x4 Matrix Match Operations (Column-Major)
function perspective(fov: number, aspect: number, near: number, far: number) {
  const f = 1.0 / Math.tan(fov / 2);
  const out = new Float32Array(16);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[14] = (2 * far * near) / (near - far);
  return out;
}

function translate(x: number, y: number, z: number) {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    x, y, z, 1
  ]);
}

function rotateX(rad: number) {
  const s = Math.sin(rad), c = Math.cos(rad);
  return new Float32Array([
    1, 0, 0, 0,
    0, c, s, 0,
    0, -s, c, 0,
    0, 0, 0, 1
  ]);
}

function rotateY(rad: number) {
  const s = Math.sin(rad), c = Math.cos(rad);
  return new Float32Array([
    c, 0, -s, 0,
    0, 1, 0, 0,
    s, 0, c, 0,
    0, 0, 0, 1
  ]);
}

function rotateZ(rad: number) {
  const s = Math.sin(rad), c = Math.cos(rad);
  return new Float32Array([
     c,  s, 0, 0,
    -s,  c, 0, 0,
     0,  0, 1, 0,
     0,  0, 0, 1
  ]);
}

function scale(x: number, y: number, z: number) {
  return new Float32Array([
    x, 0, 0, 0,
    0, y, 0, 0,
    0, 0, z, 0,
    0, 0, 0, 1
  ]);
}

function ortho(left: number, right: number, bottom: number, top: number, near: number, far: number) {
  return new Float32Array([
    2 / (right - left), 0, 0, 0,
    0, 2 / (top - bottom), 0, 0,
    0, 0, -2 / (far - near), 0,
    -(right + left) / (right - left), -(top + bottom) / (top - bottom), -(far + near) / (far - near), 1
  ]);
}

function lookAt(ex: number, ey: number, ez: number, cx: number, cy: number, cz: number, ux: number, uy: number, uz: number) {
  let z0 = ex - cx, z1 = ey - cy, z2 = ez - cz;
  let len = 1 / Math.hypot(z0, z1, z2);
  z0 *= len; z1 *= len; z2 *= len;

  let x0 = uy * z2 - uz * z1, x1 = uz * z0 - ux * z2, x2 = ux * z1 - uy * z0;
  len = Math.hypot(x0, x1, x2);
  if (!len) { x0 = 0; x1 = 0; x2 = 0; } else { len = 1 / len; x0 *= len; x1 *= len; x2 *= len; }

  let y0 = z1 * x2 - z2 * x1, y1 = z2 * x0 - z0 * x2, y2 = z0 * x1 - z1 * x0;

  return new Float32Array([
    x0, y0, z0, 0,
    x1, y1, z1, 0,
    x2, y2, z2, 0,
    -(x0 * ex + x1 * ey + x2 * ez), -(y0 * ex + y1 * ey + y2 * ez), -(z0 * ex + z1 * ey + z2 * ez), 1
  ]);
}

function multiply(a: Float32Array, b: Float32Array) {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += a[k * 4 + row] * b[col * 4 + k];
      }
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

function identity() {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1
  ]);
}

function transpose(a: Float32Array) {
  return new Float32Array([
    a[0], a[4], a[8],  a[12],
    a[1], a[5], a[9],  a[13],
    a[2], a[6], a[10], a[14],
    a[3], a[7], a[11], a[15]
  ]);
}

function invert(a: Float32Array) {
  let out = new Float32Array(16);
  let a00 = a[0], a01 = a[1], a02 = a[2], a03 = a[3];
  let a10 = a[4], a11 = a[5], a12 = a[6], a13 = a[7];
  let a20 = a[8], a21 = a[9], a22 = a[10], a23 = a[11];
  let a30 = a[12], a31 = a[13], a32 = a[14], a33 = a[15];

  let b00 = a00 * a11 - a01 * a10;
  let b01 = a00 * a12 - a02 * a10;
  let b02 = a00 * a13 - a03 * a10;
  let b03 = a01 * a12 - a02 * a11;
  let b04 = a01 * a13 - a03 * a11;
  let b05 = a02 * a13 - a03 * a12;
  let b06 = a20 * a31 - a21 * a30;
  let b07 = a20 * a32 - a22 * a30;
  let b08 = a20 * a33 - a23 * a30;
  let b09 = a21 * a32 - a22 * a31;
  let b10 = a21 * a33 - a23 * a31;
  let b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;

  if (!det) return null;
  det = 1.0 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;

  return out;
}

export default function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const originalParentRef = useRef<HTMLDivElement>(null);
  const pipWindowRef = useRef<Window | null>(null);
  const fpsRef = useRef<HTMLSpanElement>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [blurSetting, setBlurSetting] = useState(1.0);
  const blurRef = useRef(blurSetting);

  useEffect(() => {
    blurRef.current = blurSetting;
  }, [blurSetting]);

  // WASD and Camera states
  const keys = useRef({ w: false, a: false, s: false, d: false, ' ': false, control: false, shift: false });
  const camera = useRef({ x: 0, y: 0, z: 6, pitch: 0, yaw: 0 });
  const isDragging = useRef(false);
  const isTvOnRef = useRef(false);
  const currentChannelRef = useRef(0);
  
  // YouTube mode states
  const isYoutubeModeRef = useRef(false);
  const youtubeUrlRef = useRef("");
  
  const T = {
    tvX: -5.0, tvY: -1.5, tvZ: -2.0,
    sclX: 0.475,
    sclY: 0.475 * (9.0 / 16.0),
    botThick: 0.15,
  };
  const P = {
    pwrX: T.tvX + T.sclX - 0.05,
    pwrY: T.tvY - T.sclY - T.botThick/2,
    pwrZ: T.tvZ + 0.04,
    chanX: T.tvX + T.sclX - 0.15,
    yt1X: T.tvX + T.sclX - 0.22,
    yt2X: T.tvX + T.sclX - 0.27,
    yt3X: T.tvX + T.sclX - 0.32,
  };

  const eventListenersRef = useRef({
    keydown: null as any,
    keyup: null as any,
    mouseup: null as any,
    mousemove: null as any,
  });

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(err => {
        console.error(`Error attempting to enable fullscreen: ${err.message}`);
      });
    } else {
      if (document.exitFullscreen) {
        document.exitFullscreen();
      }
    }
  };

  const handlePiP = async () => {
    if (!containerRef.current || !originalParentRef.current) return;
    
    if ('documentPictureInPicture' in window) {
      if (pipWindowRef.current) {
        pipWindowRef.current.close();
        return;
      }
      try {
        const pipWin = await (window as any).documentPictureInPicture.requestWindow({
          width: 800,
          height: 450,
        });
        pipWindowRef.current = pipWin;

        const styleSheets = [...document.styleSheets];
        styleSheets.forEach((styleSheet) => {
          try {
            const cssRules = [...styleSheet.cssRules].map((rule) => rule.cssText).join('');
            const style = document.createElement('style');
            style.textContent = cssRules;
            pipWin.document.head.appendChild(style);
          } catch (e) {
            if (styleSheet.href) {
              const link = document.createElement('link');
              link.rel = 'stylesheet';
              link.href = styleSheet.href;
              pipWin.document.head.appendChild(link);
            }
          }
        });

        const container = containerRef.current;
        const origStyles = {
          width: container.style.width,
          height: container.style.height,
          maxWidth: container.style.maxWidth,
          aspectRatio: container.style.aspectRatio,
          borderRadius: container.style.borderRadius,
        };

        pipWin.document.body.appendChild(container);
        pipWin.document.body.style.margin = '0';
        pipWin.document.body.style.overflow = 'hidden';
        pipWin.document.body.style.backgroundColor = '#000';

        container.style.width = '100vw';
        container.style.height = '100vh';
        container.style.maxWidth = 'none';
        container.style.aspectRatio = 'auto';
        container.style.borderRadius = '0';

        const evts = eventListenersRef.current;
        if (evts.keydown) pipWin.addEventListener('keydown', evts.keydown);
        if (evts.keyup) pipWin.addEventListener('keyup', evts.keyup);
        if (evts.mouseup) pipWin.addEventListener('mouseup', evts.mouseup);
        if (evts.mousemove) pipWin.addEventListener('mousemove', evts.mousemove);

        pipWin.document.body.addEventListener('click', (e) => {
          const target = e.target as HTMLElement;
          if (target.closest('[data-action="pip"]')) {
            handlePiP();
          }
        });

        pipWin.addEventListener('pagehide', () => {
          pipWindowRef.current = null;
          if (originalParentRef.current && containerRef.current) {
            originalParentRef.current.appendChild(containerRef.current);
            const c = containerRef.current;
            c.style.width = origStyles.width;
            c.style.height = origStyles.height;
            c.style.maxWidth = origStyles.maxWidth;
            c.style.aspectRatio = origStyles.aspectRatio;
            c.style.borderRadius = origStyles.borderRadius;
          }
        });
      } catch (err: any) {
        console.error('Failed to open Advanced PiP:', err);
        if (err instanceof Error && err.message.includes('top-level browsing context')) {
          alert("Advanced PiP requires a top-level window. Please click the 'Open in new tab' button in the AI Studio preview to use this feature.");
        } else {
          alert('Failed to start Advanced PiP: ' + (err instanceof Error ? err.message : String(err)));
        }
      }
    } else {
      alert("Advanced Document Picture-in-Picture API is not supported in this browser. Try Chrome 116+.");
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    // Movement and camera listeners
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isYoutubeModeRef.current) {
        if (e.key === 'Escape') {
          isYoutubeModeRef.current = false;
        } else if (e.key === 'Backspace') {
          youtubeUrlRef.current = youtubeUrlRef.current.slice(0, -1);
        } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
          youtubeUrlRef.current += e.key;
        } else if (e.key === 'v' && (e.ctrlKey || e.metaKey)) {
          navigator.clipboard.readText().then(text => {
            youtubeUrlRef.current += text;
          });
        } else if (e.key === 'c' && (e.ctrlKey || e.metaKey)) {
          navigator.clipboard.writeText(youtubeUrlRef.current);
        }
        return; // capture key
      }

      const key = e.key.toLowerCase();
      if (key === 'c') {
         currentChannelRef.current = (currentChannelRef.current + 1) % 6; // Cycle 6 channels
         return;
      }
      if (keys.current.hasOwnProperty(key)) {
        if (key === ' ' || key === 'control' || key === 'shift') e.preventDefault();
        keys.current[key as keyof typeof keys.current] = true;
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (keys.current.hasOwnProperty(key)) {
        keys.current[key as keyof typeof keys.current] = false;
      }
    };
    const handleMouseDown = () => (isDragging.current = true);
    const handleMouseUp = () => (isDragging.current = false);
    const handleMouseMove = (e: MouseEvent) => {
      const targetDoc = canvas.ownerDocument;
      if (!isDragging.current && targetDoc.pointerLockElement !== canvas) return;
      camera.current.yaw -= e.movementX * 0.003;
      camera.current.pitch -= e.movementY * 0.003;
      const maxPitch = Math.PI / 2 - 0.01;
      camera.current.pitch = Math.max(-maxPitch, Math.min(maxPitch, camera.current.pitch));
    };
    const handleCanvasClick = async () => {
      const targetDoc = canvas.ownerDocument;
      if (targetDoc.pointerLockElement !== canvas) {
        try {
          // Handle standard and webkit prefixes
          const requestPointerLock = canvas.requestPointerLock || (canvas as any).mozRequestPointerLock || (canvas as any).webkitRequestPointerLock;
          if (requestPointerLock) {
            await requestPointerLock.call(canvas);
          }
        } catch (err) {
          console.warn('Pointer lock failed', err);
        }
      } else {
        const cam = camera.current;
        const forwardX = -Math.sin(cam.yaw) * Math.cos(cam.pitch);
        const forwardY = Math.sin(cam.pitch);
        const forwardZ = -Math.cos(cam.yaw) * Math.cos(cam.pitch);
        
        const cx = cam.x, cy = cam.y, cz = cam.z;

        const checkButton = (bx: number, by: number, bz: number) => {
          const cbx = bx - cx, cby = by - cy, cbz = bz - cz;
          const t = cbx * forwardX + cby * forwardY + cbz * forwardZ;
          if (t > 0) {
            const px = cx + forwardX * t;
            const py = cy + forwardY * t;
            const pz = cz + forwardZ * t;
            const dist = Math.sqrt((px-bx)**2 + (py-by)**2 + (pz-bz)**2);
            return dist < 0.1; // tighter bound for smaller buttons
          }
          return false;
        };

        if (checkButton(P.pwrX, P.pwrY, P.pwrZ)) {
           isTvOnRef.current = !isTvOnRef.current;
        } else if (checkButton(P.chanX, P.pwrY, P.pwrZ)) {
           currentChannelRef.current = (currentChannelRef.current + 1) % 6; // 6 channels
        } else if (checkButton(P.yt1X, P.pwrY, P.pwrZ) || checkButton(P.yt2X, P.pwrY, P.pwrZ) || checkButton(P.yt3X, P.pwrY, P.pwrZ)) {
           isYoutubeModeRef.current = !isYoutubeModeRef.current;
        }
      }
    };

    eventListenersRef.current = {
      keydown: handleKeyDown,
      keyup: handleKeyUp,
      mouseup: handleMouseUp,
      mousemove: handleMouseMove,
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('mousemove', handleMouseMove);
    canvas.addEventListener('mousedown', handleMouseDown);
    canvas.addEventListener('click', handleCanvasClick);

    const gl = canvas.getContext('webgl2') as WebGL2RenderingContext;
    if (!gl) {
      alert('Unable to initialize WebGL2. Your browser or machine may not support it.');
      return;
    }

    const shaderProgram = initShaderProgram(gl, vsSource, fsSource);
    const shadowShaderProgram = initShaderProgram(gl, shadowVsSource, shadowFsSource);
    if (!shaderProgram || !shadowShaderProgram) return;

    const programInfo = {
      program: shaderProgram,
      attribLocations: {
        vertexPosition: gl.getAttribLocation(shaderProgram, 'aVertexPosition'),
        vertexColor: gl.getAttribLocation(shaderProgram, 'aVertexColor'),
        vertexNormal: gl.getAttribLocation(shaderProgram, 'aVertexNormal'),
      },
      uniformLocations: {
        projectionMatrix: gl.getUniformLocation(shaderProgram, 'uProjectionMatrix'),
        modelViewMatrix: gl.getUniformLocation(shaderProgram, 'uModelViewMatrix'),
        modelMatrix: gl.getUniformLocation(shaderProgram, 'uModelMatrix'),
        normalMatrix: gl.getUniformLocation(shaderProgram, 'uNormalMatrix'),
        lightSpaceMatrix: gl.getUniformLocation(shaderProgram, 'uLightSpaceMatrix'),
        shadowMap: gl.getUniformLocation(shaderProgram, 'uShadowMap'),
        lightDirection: gl.getUniformLocation(shaderProgram, 'uLightDirection'),
        lightLumens: gl.getUniformLocation(shaderProgram, 'uLightLumens'),
        isPlatform: gl.getUniformLocation(shaderProgram, 'uIsPlatform'),
        overrideColor: gl.getUniformLocation(shaderProgram, 'uOverrideColor'),
        isScreen: gl.getUniformLocation(shaderProgram, 'uIsScreen'),
        isButton: gl.getUniformLocation(shaderProgram, 'uIsButton'),
        isOn: gl.getUniformLocation(shaderProgram, 'uIsOn'),
        channel: gl.getUniformLocation(shaderProgram, 'uChannel'),
        time: gl.getUniformLocation(shaderProgram, 'uTime'),
        screenTex: gl.getUniformLocation(shaderProgram, 'uScreenTex'),
      },
    };

    const shadowProgramInfo = {
      program: shadowShaderProgram,
      attribLocations: {
        vertexPosition: gl.getAttribLocation(shadowShaderProgram, 'aVertexPosition'),
      },
      uniformLocations: {
        lightSpaceMatrix: gl.getUniformLocation(shadowShaderProgram, 'uLightSpaceMatrix'),
        modelMatrix: gl.getUniformLocation(shadowShaderProgram, 'uModelMatrix'),
      },
    };
    
    // Shadow Map FBO Setup
    const shadowMapSize = 1024;
    const depthFramebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, depthFramebuffer);

    const depthTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, depthTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, shadowMapSize, shadowMapSize, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTexture, 0);

    // Disable color buffer writing for shadow pass
    gl.readBuffer(gl.NONE);
    gl.drawBuffers([gl.NONE]);
    
    // Rebind default framebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    // TV Texture Setup
    const tvCanvas = document.createElement('canvas');
    tvCanvas.width = 1920;
    tvCanvas.height = 1080;
    const tvCtx = tvCanvas.getContext('2d')!;
    
    const tvTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tvTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1920, 1080, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Buffer Setup
    const positionBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    const positionBase = [
      // Front face
      -1, -1,  1,   1, -1,  1,   1,  1,  1,  -1,  1,  1,
      // Back face
      -1, -1, -1,  -1,  1, -1,   1,  1, -1,   1, -1, -1,
      // Top face
      -1,  1, -1,  -1,  1,  1,   1,  1,  1,   1,  1, -1,
      // Bottom face
      -1, -1, -1,   1, -1, -1,   1, -1,  1,  -1, -1,  1,
      // Right face
       1, -1, -1,   1,  1, -1,   1,  1,  1,   1, -1,  1,
      // Left face
      -1, -1, -1,  -1, -1,  1,  -1,  1,  1,  -1,  1, -1,
    ];
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([...positionBase, ...positionBase]), gl.STATIC_DRAW);

    const faceColors = [
      [1.0, 0.0, 0.0, 1.0],    // Front face: red
      [0.0, 1.0, 0.0, 1.0],    // Back face: green
      [0.0, 0.0, 1.0, 1.0],    // Top face: blue
      [1.0, 1.0, 0.0, 1.0],    // Bottom face: yellow
      [1.0, 0.0, 1.0, 1.0],    // Right face: purple
      [0.0, 1.0, 1.0, 1.0],    // Left face: cyan
    ];
    const platformColors = [
      [0.2, 0.2, 0.2, 1.0],    // Front face
      [0.2, 0.2, 0.2, 1.0],    // Back face
      [0.3, 0.3, 0.3, 1.0],    // Top face
      [0.1, 0.1, 0.1, 1.0],    // Bottom face
      [0.25, 0.25, 0.25, 1.0], // Right face
      [0.25, 0.25, 0.25, 1.0], // Left face
    ];
    
    let colors: number[] = [];
    for (let j = 0; j < faceColors.length; ++j) {
      const c = faceColors[j];
      colors.push(...c, ...c, ...c, ...c);
    }
    for (let j = 0; j < platformColors.length; ++j) {
      const c = platformColors[j];
      colors.push(...c, ...c, ...c, ...c);
    }
    
    const colorBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(colors), gl.STATIC_DRAW);

    const normalBase = [
      // Front
      0,  0,  1,   0,  0,  1,   0,  0,  1,   0,  0,  1,
      // Back
      0,  0, -1,   0,  0, -1,   0,  0, -1,   0,  0, -1,
      // Top
      0,  1,  0,   0,  1,  0,   0,  1,  0,   0,  1,  0,
      // Bottom
      0, -1,  0,   0, -1,  0,   0, -1,  0,   0, -1,  0,
      // Right
      1,  0,  0,   1,  0,  0,   1,  0,  0,   1,  0,  0,
      // Left
     -1,  0,  0,  -1,  0,  0,  -1,  0,  0,  -1,  0,  0,
    ];
    const normalBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([...normalBase, ...normalBase]), gl.STATIC_DRAW);

    const indexBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
    const indexBase = [
      0,  1,  2,      0,  2,  3,    // front
      4,  5,  6,      4,  6,  7,    // back
      8,  9,  10,     8,  10, 11,   // top
      12, 13, 14,     12, 14, 15,   // bottom
      16, 17, 18,     16, 18, 19,   // right
      20, 21, 22,     20, 22, 23,   // left
    ];
    const indices = [...indexBase, ...indexBase.map(i => i + 24)];
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

    let cubeRotation = 0.0;
    let animationFrameId: number;
    let then = performance.now();
    let frames = 0;
    let lastFpsUpdate = then;

    const render = (nowMs: number) => {
      const deltaMs = nowMs - then;
      const deltaTime = deltaMs * 0.001; // convert to seconds
      then = nowMs;

      frames++;
      if (nowMs - lastFpsUpdate >= 1000) {
        const fps = Math.round((frames * 1000) / (nowMs - lastFpsUpdate));
        if (fpsRef.current) {
          fpsRef.current.textContent = `${fps} FPS | ${Math.round(deltaMs)} ms`;
        }
        frames = 0;
        lastFpsUpdate = nowMs;
      }

      gl.clearColor(0.05, 0.05, 0.05, 1.0); // Clear to dark gray, fully opaque
      gl.clearDepth(1.0);                 // Clear everything
      gl.enable(gl.DEPTH_TEST);           // Enable depth testing
      gl.depthFunc(gl.LEQUAL);            // Near things obscure far things

      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      // Handle Resize dynamically
      const dpr = Math.min(window.devicePixelRatio, 1.5); // Cap DPR to 1.5 for performance
      const displayWidth = Math.floor(canvas.clientWidth * dpr);
      const displayHeight = Math.floor(canvas.clientHeight * dpr);
      if (canvas.width !== displayWidth || canvas.height !== displayHeight) {
        canvas.width = displayWidth;
        canvas.height = displayHeight;
      }
      gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);

      const fieldOfView = 45 * Math.PI / 180;
      const aspect = gl.canvas.width / gl.canvas.height;
      const zNear = 0.1;
      const zFar = 100.0;
      const projectionMatrix = perspective(fieldOfView, aspect, zNear, zFar);

      // Update camera position based on WASD
      let moveSpeed = 5.0 * deltaTime;
      if (keys.current.shift) moveSpeed *= 2.5;

      const cam = camera.current;
      
      // Moving relative to camera's orientation (including pitch for forward/backward)
      const forwardX = -Math.sin(cam.yaw) * Math.cos(cam.pitch);
      const forwardY = Math.sin(cam.pitch);
      const forwardZ = -Math.cos(cam.yaw) * Math.cos(cam.pitch);
      
      const rightX = Math.cos(cam.yaw);
      const rightZ = -Math.sin(cam.yaw);

      if (keys.current.w) {
        cam.x += forwardX * moveSpeed;
        cam.y += forwardY * moveSpeed;
        cam.z += forwardZ * moveSpeed;
      }
      if (keys.current.s) {
        cam.x -= forwardX * moveSpeed;
        cam.y -= forwardY * moveSpeed;
        cam.z -= forwardZ * moveSpeed;
      }
      if (keys.current.a) {
        cam.x -= rightX * moveSpeed;
        cam.z -= rightZ * moveSpeed;
      }
      if (keys.current.d) {
        cam.x += rightX * moveSpeed;
        cam.z += rightZ * moveSpeed;
      }
      if (keys.current[' ']) cam.y += moveSpeed;
      if (keys.current.control) cam.y -= moveSpeed;

      cubeRotation += 0.5 * deltaTime;

      let viewMatrix = identity();
      viewMatrix = multiply(viewMatrix, rotateX(-cam.pitch));
      viewMatrix = multiply(viewMatrix, rotateY(-cam.yaw));
      viewMatrix = multiply(viewMatrix, translate(-cam.x, -cam.y, -cam.z));

      // Tell WebGL how to pull out the positions
      {
        const numComponents = 3;
        const type = gl.FLOAT;
        const normalize = false;
        const stride = 0;
        const offset = 0;
        gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
        gl.vertexAttribPointer(
          programInfo.attribLocations.vertexPosition,
          numComponents,
          type,
          normalize,
          stride,
          offset
        );
        gl.enableVertexAttribArray(programInfo.attribLocations.vertexPosition);
      }

      // Tell WebGL how to pull out the colors
      {
        const numComponents = 4;
        const type = gl.FLOAT;
        const normalize = false;
        const stride = 0;
        const offset = 0;
        gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
        gl.vertexAttribPointer(
          programInfo.attribLocations.vertexColor,
          numComponents,
          type,
          normalize,
          stride,
          offset
        );
        gl.enableVertexAttribArray(programInfo.attribLocations.vertexColor);
      }

      {
        const numComponents = 3;
        const type = gl.FLOAT;
        const normalize = false;
        const stride = 0;
        const offset = 0;
        gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
        gl.vertexAttribPointer(
          programInfo.attribLocations.vertexNormal,
          numComponents,
          type,
          normalize,
          stride,
          offset
        );
        gl.enableVertexAttribArray(programInfo.attribLocations.vertexNormal);
      }

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);

    // 1. Calculate Light Space Matrix
    const lightDirNorm = [0.8, 1.5, 0.5];
    const len = Math.hypot(0.8, 1.5, 0.5);
    const ld = [0.8/len, 1.5/len, 0.5/len];
    
    // Tightly fit the projection around the cube and TV to maximize shadow map resolution
    const lightPos = [ld[0]*20, ld[1]*20, ld[2]*20];
    const lightProj = ortho(-15.0, 15.0, -15.0, 15.0, 1.0, 50.0);
    const lightView = lookAt(lightPos[0], lightPos[1], lightPos[2], 0, 0, 0, 0, 1, 0);
    const lightSpaceMatrix = multiply(lightProj, lightView);

    const type = gl.UNSIGNED_SHORT;

    // --- PRECOMPUTE STATIC MATRICES ---
    const platformMatrix = multiply(translate(0, -2.5, 0), scale(50, 0.5, 50));
    
    // --- TV GEOMETRY CONSTANTS ---
    const tvX = -5.0;
    const tvY = -1.5;
    const tvZ = -2.0;
    const sclX = 0.475; 
    const sclY = 0.475 * (9.0 / 16.0); 
    const thick = 0.05; 
    const botThick = 0.15; 
    
    // Derived button positions
    const pwrBtnX = tvX + sclX - 0.05;
    const pwrBtnY = tvY - sclY - botThick/2;
    const pwrBtnZ = tvZ + 0.04;
    
    const chanBtnX = tvX + sclX - 0.15;
    
    const yt1X = tvX + sclX - 0.22;
    const yt2X = tvX + sclX - 0.27;
    const yt3X = tvX + sclX - 0.32;

    const btnMatrix = multiply(translate(pwrBtnX, pwrBtnY, pwrBtnZ), scale(0.03, 0.03, 0.01));
    const chanBtnMatrix = multiply(translate(chanBtnX, pwrBtnY, pwrBtnZ), scale(0.02, 0.02, 0.01));
    
    const ytBtnMatrix1 = multiply(translate(yt1X, pwrBtnY, pwrBtnZ), scale(0.015, 0.015, 0.01));
    const ytBtnMatrix2 = multiply(translate(yt2X, pwrBtnY, pwrBtnZ), scale(0.015, 0.015, 0.01));
    const ytBtnMatrix3 = multiply(translate(yt3X, pwrBtnY, pwrBtnZ), scale(0.015, 0.015, 0.01));

    // Short TV Table under the TV
    const tvTableMatrix = multiply(translate(tvX, tvY - sclY - botThick - 0.2, tvZ), scale(0.6, 0.05, 0.2));
    const tvTableLeg1 = multiply(translate(tvX - 0.5, tvY - sclY - botThick - 0.45, tvZ - 0.15), scale(0.02, 0.25, 0.02));
    const tvTableLeg2 = multiply(translate(tvX + 0.5, tvY - sclY - botThick - 0.45, tvZ - 0.15), scale(0.02, 0.25, 0.02));
    const tvTableLeg3 = multiply(translate(tvX - 0.5, tvY - sclY - botThick - 0.45, tvZ + 0.15), scale(0.02, 0.25, 0.02));
    const tvTableLeg4 = multiply(translate(tvX + 0.5, tvY - sclY - botThick - 0.45, tvZ + 0.15), scale(0.02, 0.25, 0.02));

    const tvBackMatrix = multiply(translate(tvX, tvY - (botThick - thick)/2, tvZ - 0.05), scale(sclX + thick, sclY + (thick + botThick)/2, 0.05));
    const tvLeftMatrix = multiply(translate(tvX - sclX - thick/2, tvY - (botThick - thick)/2, tvZ + 0.02), scale(thick/2, sclY + (thick + botThick)/2, 0.02));
    const tvRightMatrix = multiply(translate(tvX + sclX + thick/2, tvY - (botThick - thick)/2, tvZ + 0.02), scale(thick/2, sclY + (thick + botThick)/2, 0.02));
    const tvTopMatrix = multiply(translate(tvX, tvY + sclY + thick/2, tvZ + 0.02), scale(sclX + thick, thick/2, 0.02));
    const tvBotMatrix = multiply(translate(tvX, tvY - sclY - botThick/2, tvZ + 0.02), scale(sclX + thick, botThick/2, 0.02));
    const tvScreenMatrix = multiply(translate(tvX, tvY, tvZ + 0.03), scale(sclX, sclY, 0.01));
    
    // Antennas smaller and on the right side
    let ant1Matrix = multiply(translate(tvX + sclX - 0.1, tvY + sclY + thick + 0.15, tvZ), rotateZ(-0.3));
    ant1Matrix = multiply(ant1Matrix, scale(0.005, 0.15, 0.005));
    let ant2Matrix = multiply(translate(tvX + sclX, tvY + sclY + thick + 0.15, tvZ), rotateZ(0.3));
    ant2Matrix = multiply(ant2Matrix, scale(0.005, 0.15, 0.005));
    const antBaseMatrix = multiply(translate(tvX + sclX - 0.05, tvY + sclY + thick, tvZ), scale(0.04, 0.01, 0.01));
    
    let legLF = multiply(translate(tvX - sclX + 0.1, tvY - sclY - botThick - 0.075, tvZ + 0.05), rotateX(0.3));
    legLF = multiply(legLF, scale(0.015, 0.075, 0.015));
    let legLB = multiply(translate(tvX - sclX + 0.1, tvY - sclY - botThick - 0.075, tvZ - 0.1), rotateX(-0.3));
    legLB = multiply(legLB, scale(0.015, 0.075, 0.015));
    let legRF = multiply(translate(tvX + sclX - 0.1, tvY - sclY - botThick - 0.075, tvZ + 0.05), rotateX(0.3));
    legRF = multiply(legRF, scale(0.015, 0.075, 0.015));
    let legRB = multiply(translate(tvX + sclX - 0.1, tvY - sclY - botThick - 0.075, tvZ - 0.1), rotateX(-0.3));
    legRB = multiply(legRB, scale(0.015, 0.075, 0.015));

    function renderScene(isShadowPass: boolean) {
        function drawObject(transformMatrix: Float32Array, color: number[] | null, isScreen: boolean, isButton: boolean, offset: number) {
          if (isShadowPass) {
            gl.uniformMatrix4fv(shadowProgramInfo.uniformLocations.modelMatrix, false, transformMatrix);
            gl.drawElements(gl.TRIANGLES, 36, type, offset);
          } else {
            const modelViewMatrix = multiply(viewMatrix, transformMatrix);
            const normalMatrix = transpose(invert(transformMatrix) || identity());

            gl.uniformMatrix4fv(programInfo.uniformLocations.modelViewMatrix, false, modelViewMatrix);
            gl.uniformMatrix4fv(programInfo.uniformLocations.modelMatrix, false, transformMatrix);
            gl.uniformMatrix4fv(programInfo.uniformLocations.normalMatrix, false, normalMatrix);
            
            if (color && color.length === 4) {
              gl.uniform4fv(programInfo.uniformLocations.overrideColor, color);
            } else {
              gl.uniform4fv(programInfo.uniformLocations.overrideColor, [0, 0, 0, 0]);
            }
            
            gl.uniform1f(programInfo.uniformLocations.isScreen, isScreen ? 1.0 : 0.0);
            gl.uniform1f(programInfo.uniformLocations.isButton, isButton ? 1.0 : 0.0);
            
            gl.drawElements(gl.TRIANGLES, 36, type, offset);
          }
        }

        // Draw Platform
        if (!isShadowPass) gl.uniform1f(programInfo.uniformLocations.isPlatform, 1.0);
        drawObject(platformMatrix, null, false, false, 72);

        // Draw Cube
        if (!isShadowPass) gl.uniform1f(programInfo.uniformLocations.isPlatform, 0.0);
        let cubeMatrix = identity();
        cubeMatrix = multiply(cubeMatrix, scale(0.75, 0.75, 0.75));
        cubeMatrix = multiply(cubeMatrix, rotateX(cubeRotation));
        cubeMatrix = multiply(cubeMatrix, rotateY(cubeRotation * 0.7));
        drawObject(cubeMatrix, null, false, false, 0);

        // TV Table
        const tableColor = [0.4, 0.25, 0.1, 1.0]; // Wood color
        drawObject(tvTableMatrix, tableColor, false, false, 0);
        drawObject(tvTableLeg1, [0.1, 0.1, 0.1, 1.0], false, false, 0);
        drawObject(tvTableLeg2, [0.1, 0.1, 0.1, 1.0], false, false, 0);
        drawObject(tvTableLeg3, [0.1, 0.1, 0.1, 1.0], false, false, 0);
        drawObject(tvTableLeg4, [0.1, 0.1, 0.1, 1.0], false, false, 0);

        // TV Components
        drawObject(tvBackMatrix, [0.12, 0.12, 0.12, 1.0], false, false, 0);
        drawObject(tvLeftMatrix, [0.1, 0.1, 0.1, 1.0], false, false, 0);
        drawObject(tvRightMatrix, [0.1, 0.1, 0.1, 1.0], false, false, 0);
        drawObject(tvTopMatrix, [0.1, 0.1, 0.1, 1.0], false, false, 0);
        drawObject(tvBotMatrix, [0.1, 0.1, 0.1, 1.0], false, false, 0);
        
        // Antennas
        drawObject(ant1Matrix, [0.8, 0.8, 0.8, 1.0], false, false, 0);
        drawObject(ant2Matrix, [0.8, 0.8, 0.8, 1.0], false, false, 0);
        drawObject(antBaseMatrix, [0.2, 0.2, 0.2, 1.0], false, false, 0);
        
        // TV Screen (Recessed)
        drawObject(tvScreenMatrix, [0.0, 0.0, 0.0, 1.0], true, false, 0);
        
        // Stand Legs
        const legColor = [0.15, 0.15, 0.15, 1.0];
        drawObject(legLF, legColor, false, false, 0);
        drawObject(legLB, legColor, false, false, 0);
        drawObject(legRF, legColor, false, false, 0);
        drawObject(legRB, legColor, false, false, 0);
        
        // TV Power Button
        drawObject(btnMatrix, [0.0, 0.0, 0.0, 0.0], false, true, 0);
        // TV Channel Button
        drawObject(chanBtnMatrix, [0.4, 0.4, 0.5, 1.0], false, false, 0);
        
        // YouTube buttons
        drawObject(ytBtnMatrix1, [0.8, 0.1, 0.1, 1.0], false, false, 0);
        drawObject(ytBtnMatrix2, [0.2, 0.6, 0.2, 1.0], false, false, 0);
        drawObject(ytBtnMatrix3, [0.2, 0.2, 0.8, 1.0], false, false, 0);
      }

      // --- PASS 1: DOMAIN TO SHADOW MAP ---
      gl.bindFramebuffer(gl.FRAMEBUFFER, depthFramebuffer);
      gl.viewport(0, 0, shadowMapSize, shadowMapSize);
      gl.clear(gl.DEPTH_BUFFER_BIT);

      gl.useProgram(shadowProgramInfo.program);
      
      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
      gl.vertexAttribPointer(shadowProgramInfo.attribLocations.vertexPosition, 3, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(shadowProgramInfo.attribLocations.vertexPosition);

      gl.uniformMatrix4fv(shadowProgramInfo.uniformLocations.lightSpaceMatrix, false, lightSpaceMatrix);
      
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.FRONT); // prevent peter panning
      renderScene(true);
      gl.cullFace(gl.BACK);

      // --- UPDATE TV SCREEN TEXTURE ---
      const t = nowMs * 0.001;
      
      if (isYoutubeModeRef.current) {
        tvCtx.fillStyle = '#0a0a1a';
        tvCtx.fillRect(0, 0, 1920, 1080);
        
        tvCtx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        tvCtx.font = 'bold 80px monospace';
        tvCtx.textAlign = 'center';
        tvCtx.textBaseline = 'middle';
        
        const blink = Math.floor(t * 2) % 2 === 0 ? '_' : ' ';
        tvCtx.fillText(`${youtubeUrlRef.current}${blink}`, 960, 480);
        
        tvCtx.fillStyle = 'rgba(255, 255, 255, 0.4)';
        tvCtx.font = '60px monospace';
        tvCtx.fillText('(youtube:url)', 960, 600);
        
        tvCtx.font = '40px monospace';
        tvCtx.fillText('PRESS ESC TO EXIT', 960, 700);
      } else {
        tvCtx.fillStyle = '#0a0a1a';
        tvCtx.fillRect(0, 0, 1920, 1080);
        
        if (currentChannelRef.current === 2) {
          // BIBLE LIBRARY / NEWS CHANNEL
          tvCtx.fillStyle = '#0f172a'; // dark blue slate back
          tvCtx.fillRect(0, 0, 1920, 1080);
          
          tvCtx.fillStyle = '#1e293b';
          tvCtx.fillRect(0, 0, 400, 1080); // sidebar
          
          tvCtx.fillStyle = 'rgba(255, 255, 255, 0.9)';
          tvCtx.textAlign = 'left';
          tvCtx.textBaseline = 'top';
          
          // Sidebar texts
          tvCtx.font = 'bold 50px "Inter", sans-serif';
          tvCtx.fillText('BIBLE LIBRARY', 40, 50);
          
          tvCtx.font = '36px "Inter", sans-serif';
          tvCtx.fillStyle = '#38bdf8';
          tvCtx.fillText('1. Genesis', 40, 150);
          tvCtx.fillStyle = '#94a3b8';
          tvCtx.fillText('2. Exodus', 40, 220);
          tvCtx.fillText('3. Leviticus', 40, 290);
          tvCtx.fillText('4. Numbers', 40, 360);
          
          // Main content
          tvCtx.fillStyle = '#f8fafc';
          tvCtx.font = 'bold 80px "Inter", serif';
          tvCtx.fillText('Genesis 1:1', 500, 100);
          
          tvCtx.font = '50px "Inter", serif';
          tvCtx.fillStyle = '#cbd5e1';
          const text = "In the beginning God created the heaven and the earth.";
          const words = text.split(' ');
          let line = '';
          let y = 250;
          for (let i = 0; i < words.length; i++) {
              let testLine = line + words[i] + ' ';
              let metrics = tvCtx.measureText(testLine);
              if (metrics.width > 1300 && i > 0) {
                  tvCtx.fillText(line, 500, y);
                  line = words[i] + ' ';
                  y += 70;
              } else {
                  line = testLine;
              }
          }
          tvCtx.fillText(line, 500, y);
          
          // Breaking News Lower Third
          tvCtx.fillStyle = '#dc2626';
          tvCtx.fillRect(0, 900, 1920, 180);
          tvCtx.fillStyle = 'white';
          tvCtx.font = 'bold 80px "Inter", sans-serif';
          tvCtx.fillText('BREAKING:', 40, 950);
          
          const tickerT = Math.floor(nowMs / 10);
          const scroll = -(tickerT % 2500); 
          tvCtx.font = '60px "Inter", sans-serif';
          tvCtx.fillStyle = '#fde047';
          tvCtx.fillText('NEW SCROLL DISCOVERED IN CAVE ... SCHOLARS AMAZED ...', 550 + scroll, 960);
          
        } else {
          // DVD icon bounce logic
          const speedX = 250;
          const speedY = 200;
          const w = 450;
          const h = 150;
          let x = (t * speedX) % (1920 * 2 - w * 2);
          let y = (t * speedY) % (1080 * 2 - h * 2);
          if (x > 1920 - w) x = (1920 - w) * 2 - x;
          if (y > 1080 - h) y = (1080 - h) * 2 - y;
          
          // Colors cycle
          const hue = (t * 50) % 360;
          tvCtx.fillStyle = `hsl(${hue}, 100%, 60%)`;
          
          // DVD Name
          tvCtx.font = 'bold 120px "Inter", sans-serif';
          tvCtx.textAlign = 'left';
          tvCtx.textBaseline = 'top';
          tvCtx.fillText('HD VIDEO', x, y);
        }

        // Channel script - clean static indicator
        tvCtx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        tvCtx.font = `bold 60px monospace`;
        tvCtx.textAlign = 'right';
        tvCtx.textBaseline = 'top';
        tvCtx.fillText(`HDMI ${currentChannelRef.current}`, 1860, 60);

        // Camera lens internal focus vision logic
        tvCtx.fillStyle = 'rgba(0, 255, 0, 0.6)';
        tvCtx.font = '36px monospace';
        tvCtx.textAlign = 'left';
        tvCtx.fillText('REC \u25CF', 60, 75);
        tvCtx.fillText(`VISION DOF: ${blurRef.current > 0 ? '+' : ''}${blurRef.current.toFixed(2)}`, 60, 135);
        
        // Crosshair
        tvCtx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
        tvCtx.lineWidth = 3;
        tvCtx.beginPath();
        tvCtx.moveTo(960, 420); tvCtx.lineTo(960, 660);
        tvCtx.moveTo(840, 540); tvCtx.lineTo(1080, 540);
        tvCtx.stroke();
        
        tvCtx.beginPath();
        tvCtx.arc(960, 540, 150, 0, Math.PI * 2);
        tvCtx.stroke();
      }

      gl.bindTexture(gl.TEXTURE_2D, tvTexture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1920, 1080, gl.RGBA, gl.UNSIGNED_BYTE, tvCanvas);

      // --- PASS 2: RENDER SCENE ---
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);

      gl.useProgram(programInfo.program);

      // Re-enable vertex attribs for main shader
      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
      gl.vertexAttribPointer(programInfo.attribLocations.vertexPosition, 3, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(programInfo.attribLocations.vertexPosition);

      gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
      gl.vertexAttribPointer(programInfo.attribLocations.vertexColor, 4, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(programInfo.attribLocations.vertexColor);

      gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
      gl.vertexAttribPointer(programInfo.attribLocations.vertexNormal, 3, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(programInfo.attribLocations.vertexNormal);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, depthTexture);
      gl.uniform1i(programInfo.uniformLocations.shadowMap, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, tvTexture);
      gl.uniform1i(programInfo.uniformLocations.screenTex, 1);

      gl.uniformMatrix4fv(programInfo.uniformLocations.projectionMatrix, false, projectionMatrix);
      gl.uniformMatrix4fv(programInfo.uniformLocations.lightSpaceMatrix, false, lightSpaceMatrix);
      
      gl.uniform3f(programInfo.uniformLocations.lightDirection, ld[0], ld[1], ld[2]);
      gl.uniform1f(programInfo.uniformLocations.lightLumens, 20000.0);
      gl.uniform1f(programInfo.uniformLocations.time, nowMs * 0.001);
      gl.uniform1f(programInfo.uniformLocations.isOn, isTvOnRef.current ? 1.0 : 0.0);
      gl.uniform1f(programInfo.uniformLocations.channel, isYoutubeModeRef.current ? 5.0 : currentChannelRef.current);

      renderScene(false);

      animationFrameId = requestAnimationFrame(render);
    };
    
    animationFrameId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(animationFrameId);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('mousemove', handleMouseMove);
      canvas.removeEventListener('mousedown', handleMouseDown);
      canvas.removeEventListener('click', handleCanvasClick);
    };
  }, []);

  return (
    <div className={`w-full h-screen bg-neutral-900 flex flex-col items-center justify-center ${isFullscreen ? 'p-0' : 'p-8'}`}>
      {!isFullscreen && (
        <div className="text-center mb-6">
          <h1 className="text-3xl font-bold text-white mb-2 tracking-tight">Pure WebGL Cube</h1>
          <p className="text-neutral-400 max-w-md mx-auto">
            A completely library-free WebGL implementation showing a 3D rotating cube. 
            Use <kbd className="bg-neutral-800 px-1 rounded text-neutral-200 shadow-sm border border-neutral-700 font-mono text-sm">WASD</kbd> to move, <kbd className="bg-neutral-800 px-1 rounded text-neutral-200 shadow-sm border border-neutral-700 font-mono text-sm">Space</kbd>/<kbd className="bg-neutral-800 px-1 rounded text-neutral-200 shadow-sm border border-neutral-700 font-mono text-sm">Ctrl</kbd> for up/down, <kbd className="bg-neutral-800 px-1 rounded text-neutral-200 shadow-sm border border-neutral-700 font-mono text-sm">Shift</kbd> to run. Drag or click the canvas to look around. Press <kbd className="bg-neutral-800 px-1 rounded text-neutral-200 shadow-sm border border-neutral-700 font-mono text-sm">C</kbd> or click TV buttons to change channels.
          </p>
        </div>
      )}
      <div ref={originalParentRef} className={`w-full flex justify-center ${isFullscreen ? 'max-w-none h-full' : 'max-w-3xl'}`}>
        <div ref={containerRef} className={`relative w-full bg-black overflow-hidden group ${isFullscreen ? 'h-full rounded-none aspect-auto' : 'aspect-[16/9] rounded-2xl shadow-2xl ring-1 ring-white/10'}`}>
          <canvas
            ref={canvasRef}
            className="absolute inset-0 w-full h-full block cursor-crosshair"
          />
          {/* Crosshair */}
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-50 mix-blend-difference">
            <div className="w-4 h-4 relative">
              <div className="absolute top-1/2 left-0 w-full h-px bg-white -translate-y-1/2"></div>
              <div className="absolute left-1/2 top-0 w-px h-full bg-white -translate-x-1/2"></div>
            </div>
          </div>
          <div className="absolute top-4 left-4 z-10 font-mono text-[10px] text-green-400 bg-black/60 px-2 py-1 rounded shadow pointer-events-none select-none">
            <span ref={fpsRef}>-- FPS | -- ms</span>
          </div>
          <div className="absolute bottom-4 left-4 right-4 flex justify-end gap-2 opacity-0 group-hover:opacity-100 transition-opacity z-10 transition-all duration-300">
            <button 
              onClick={toggleFullscreen}
              className="bg-white/10 hover:bg-white/30 text-white p-2 rounded-lg backdrop-blur-md flex items-center justify-center gap-2 cursor-pointer pointer-events-auto"
              title={isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
            >
              {isFullscreen ? (
                <Minimize className="w-5 h-5" />
              ) : (
                <Maximize className="w-5 h-5" />
              )}
              {isFullscreen && <span className="text-sm font-medium">Exit Fullscreen</span>}
            </button>
            <button 
              data-action="pip"
              onClick={handlePiP}
              className="bg-white/10 hover:bg-white/30 text-white p-2 rounded-lg backdrop-blur-md flex items-center justify-center gap-2 cursor-pointer pointer-events-auto"
              title="Advanced Picture in Picture"
            >
              <PictureInPicture className="w-5 h-5" />
              <span className="text-sm font-medium hidden sm:inline">Advanced PiP</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
