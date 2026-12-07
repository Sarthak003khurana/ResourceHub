import React from 'react';
import ColorBends from './ColorBends.jsx';

export default function GlobalBackground() {
  return (
    <div className="rh-global-background" aria-hidden="true">
      <ColorBends
        colors={['#6D28D9', '#A855F7', '#D946EF']}
        rotation={-35}
        speed={0.3}
        scale={1}
        frequency={1}
        warpStrength={1.2}
        mouseInfluence={0.4}
        noise={0.025}
        parallax={0.3}
        iterations={1}
        intensity={1.25}
        bandWidth={6.5}
        transparent={true}
        autoRotate={0}
      />
    </div>
  );
}
