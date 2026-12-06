import React from 'react';

// Corner-bracket border component with hover "pop" animation.
// Four L-shaped brackets at each corner. On hover, they scale out briefly
// via the .corner-pop-hover + .corner-mark CSS in globals.css.

export default function CornerBrackets({ children, color = 'var(--x-CFCBF7)', size = 10, thickness = 1, className = '' }) {
  return (
    <div className={`relative corner-pop-hover ${className}`}>
      <span className="corner-mark absolute top-0 left-0 origin-top-left" style={{ width: size, height: size, borderTopWidth: thickness, borderLeftWidth: thickness, borderTopColor: color, borderLeftColor: color, borderTopStyle: 'solid', borderLeftStyle: 'solid' }} />
      <span className="corner-mark absolute top-0 right-0 origin-top-right" style={{ width: size, height: size, borderTopWidth: thickness, borderRightWidth: thickness, borderTopColor: color, borderRightColor: color, borderTopStyle: 'solid', borderRightStyle: 'solid' }} />
      <span className="corner-mark absolute bottom-0 left-0 origin-bottom-left" style={{ width: size, height: size, borderBottomWidth: thickness, borderLeftWidth: thickness, borderBottomColor: color, borderLeftColor: color, borderBottomStyle: 'solid', borderLeftStyle: 'solid' }} />
      <span className="corner-mark absolute bottom-0 right-0 origin-bottom-right" style={{ width: size, height: size, borderBottomWidth: thickness, borderRightWidth: thickness, borderBottomColor: color, borderRightColor: color, borderBottomStyle: 'solid', borderRightStyle: 'solid' }} />
      {children}
    </div>
  );
}
