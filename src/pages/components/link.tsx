import { useLocation } from 'wouter-preact'
import type { LinkProps } from 'wouter-preact'
import type { SignalLike } from 'preact'

const isExternalUrl = (href?: string) =>
  href ? href.startsWith('http')
    || href.startsWith('//')
    || href.startsWith('mailto:')
    || href.startsWith('tel:') : false

export const Link = ({
  to = '',
  href = to,
  ...rest
}: LinkProps & { href?: string | (string & SignalLike<string>) }) => {
  // @ts-ignore
  if (isExternalUrl(rest.href = href)) {
    rest.target = '_blank'
    rest.rel = 'noopener noreferrer'
  } else {
    rest.is = 'i-l'
  }

  const [pathname] = useLocation()
  const baseClass = typeof rest.class === 'string' || !rest?.class
    ? (rest.class || '') as string
    : ''
  rest.class = baseClass + (pathname === href ? ' active' : '')

  // @ts-ignore
  !href && (delete rest.href)
  // @ts-ignore
  return <a {...rest} />
}
