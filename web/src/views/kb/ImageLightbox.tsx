import { useState } from 'react';

import { Pressable } from '@/components/ui/button';
import { Lightbox } from '@/components/ui/lightbox';

/** A picture in a document. Pressing it shows it as large as it goes. */
export function ImageLightbox({ src, alt }: { src: string; alt: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        onClick={() => setOpen(true)}
        aria-label={alt ? `Open image: ${alt}` : 'Open image'}
        className="inline-block max-w-full cursor-zoom-in align-middle"
      >
        <img src={src} alt={alt} className="max-w-full rounded-lg" />
      </Pressable>
      {open && (
        <Lightbox src={src} name={alt} onClose={() => setOpen(false)}>
          {alt}
        </Lightbox>
      )}
    </>
  );
}
