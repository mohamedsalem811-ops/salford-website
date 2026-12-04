/** The root of every page, storefront and admin. Without the doctype first, browsers draw the page in "quirks mode"
 *  (old-browser rules: tables, image gaps and heights behave differently), so it lives here, in one place. */
import type { Child } from 'hono/jsx'
import { raw } from 'hono/html'

export const DOCTYPE = '<!DOCTYPE html>'

export const Html = ({ children, ...attrs }: { lang: string; dir?: 'rtl' | 'ltr'; children?: Child }) => (
  <>
    {raw(DOCTYPE)}
    <html {...attrs}>{children}</html>
  </>
)
