import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Shows Markdown. HTML inside it is left out, so a text can never run code. */
export function Markdown({ children }: { children: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      components={{
        // The page has its title already
        h1: ({ children }) => <h2>{children}</h2>,
        table: ({ children }) => <div className="table" tabIndex={0} role="region" aria-label="Table"><table>{children}</table></div>,
        img: ({ src, alt }) => <img src={src} alt={alt ?? ""} loading="lazy" />,
      }}
    >
      {children}
    </ReactMarkdown>
  );
}
