import { useState } from 'react'
import type { Attachment } from '../api.js'
import { Icon } from './icons.js'

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])

function isImage(file: Attachment): boolean {
  const declared = file.mimetype?.split(';')[0]?.trim().toLowerCase()
  if (declared && declared !== 'application/octet-stream') return IMAGE_TYPES.has(declared)
  return IMAGE_EXTENSIONS.has(file.name.split('.').pop()?.toLowerCase() ?? '')
}

export function Attachments({ files, base }: { files: Attachment[]; base: string }) {
  const [broken, setBroken] = useState<number[]>([])
  if (files.length === 0) return null
  const listed = files.map((file, index) => ({ ...file, index }))
  const images = listed.filter((file) => isImage(file) && !broken.includes(file.index))
  const others = listed.filter((file) => !images.includes(file))
  return (
    <>
      {images.length > 0 ? (
        <div className={`thumbs ${images.length === 1 ? 'single' : ''}`}>
          {images.map((image) => (
            <a key={image.index} href={`${base}/${image.index}`} target="_blank" rel="noreferrer">
              <img
                src={`${base}/${image.index}`}
                alt={image.name}
                loading="lazy"
                onError={() => setBroken((current) => [...current, image.index])}
              />
            </a>
          ))}
        </div>
      ) : null}
      {others.length > 0 ? (
        <div className="files">
          {others.map((file) => (
            <a key={file.index} className="attachment" href={file.url} target="_blank" rel="noreferrer">
              <Icon name="file" size={14} />
              <span>{file.name}</span>
            </a>
          ))}
        </div>
      ) : null}
    </>
  )
}
