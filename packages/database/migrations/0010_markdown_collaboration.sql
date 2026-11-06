CREATE FUNCTION yfp_markdown_escape(value text) RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
	result text := '';
	normalized_value text := replace(replace(value, E'\r\n', E'\n'), E'\r', E'\n');
	current_character text;
	index_position integer;
BEGIN
	FOR index_position IN 1..char_length(normalized_value) LOOP
		current_character := substr(normalized_value, index_position, 1);
		IF current_character = E'\n' THEN
			result := result || chr(92) || E'\n';
			CONTINUE;
		END IF;
		IF strpos(E'\\`*_[]<>#+-!|~.=&$%^{}', current_character) > 0 THEN
			result := result || E'\\';
		END IF;
		result := result || current_character;
	END LOOP;
	RETURN result;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION yfp_markdown_resource(kind text, resource_id text, label text) RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
	SELECT '[' || yfp_markdown_escape(label) || '](' || kind || ':' || resource_id || ')'
$$;
--> statement-breakpoint
CREATE FUNCTION yfp_rich_inline_markdown(inline jsonb) RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
	result text := '';
	marks jsonb := coalesce(inline -> 'marks', '{}'::jsonb);
	link_url text;
	raw_text text;
	leading_text text;
	remaining_text text;
	core_text text;
	trailing_text text;
BEGIN
	CASE inline ->> 'type'
		WHEN 'text' THEN
			raw_text := coalesce(inline ->> 'text', '');
			leading_text := coalesce(substring(raw_text FROM '^[[:space:]]*'), '');
			remaining_text := coalesce(substring(raw_text FROM char_length(leading_text) + 1), '');
			trailing_text := coalesce(substring(remaining_text FROM '[[:space:]]*$'), '');
			core_text := left(remaining_text, char_length(remaining_text) - char_length(trailing_text));
			IF core_text <> '' THEN
				result := yfp_markdown_escape(core_text);
				IF marks ->> 'strike' = 'true' THEN result := '~~' || result || '~~'; END IF;
				IF marks ->> 'italic' = 'true' THEN result := '*' || result || '*'; END IF;
				IF marks ->> 'bold' = 'true' THEN result := '**' || result || '**'; END IF;
				link_url := marks ->> 'link';
				IF link_url IS NOT NULL THEN result := '[' || result || '](<' || replace(replace(link_url, '<', '%3C'), '>', '%3E') || '>)'; END IF;
			END IF;
			RETURN yfp_markdown_escape(leading_text) || result || yfp_markdown_escape(trailing_text);
		WHEN 'mention' THEN RETURN yfp_markdown_resource('mention', inline ->> 'personId', '@' || regexp_replace(coalesce(inline ->> 'label', ''), '^@+', ''));
		WHEN 'attachment' THEN RETURN yfp_markdown_resource('attachment', inline ->> 'attachmentId', '附件');
		WHEN 'documentReference' THEN RETURN yfp_markdown_resource('document', inline ->> 'documentReferenceId', '文档');
		WHEN 'objectReference' THEN RETURN yfp_markdown_resource('issue', inline ->> 'objectId', inline ->> 'label');
		ELSE RETURN '';
	END CASE;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION yfp_rich_code_markdown(block jsonb) RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
	code text := coalesce(block ->> 'code', '');
	language text := nullif(btrim(block ->> 'language'), '');
	backtick_length integer;
	fence text;
BEGIN
	SELECT coalesce(max(char_length(match.run[1])), 0)
	INTO backtick_length
	FROM regexp_matches(code, '`+', 'g') AS match(run);
	fence := repeat('`', greatest(3, backtick_length + 1));
	IF language IS NOT NULL AND language !~ '^[A-Za-z0-9_+-]+$' THEN language := NULL; END IF;
	RETURN fence || coalesce(language, '') || E'\n' || code || CASE WHEN right(code, 1) = E'\n' THEN '' ELSE E'\n' END || fence;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION yfp_rich_block_markdown(block jsonb) RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
	result text;
BEGIN
	CASE block ->> 'type'
		WHEN 'paragraph' THEN
			SELECT coalesce(string_agg(yfp_rich_inline_markdown(child.value), '' ORDER BY child.ordinality), '')
			INTO result
			FROM jsonb_array_elements(coalesce(block -> 'children', '[]'::jsonb)) WITH ORDINALITY AS child(value, ordinality);
			RETURN result;
		WHEN 'bulletList' THEN
			SELECT coalesce(string_agg('- ' || replace(coalesce((
				SELECT string_agg(yfp_rich_inline_markdown(child.value), '' ORDER BY child.ordinality)
				FROM jsonb_array_elements(item.value) WITH ORDINALITY AS child(value, ordinality)
			), ''), E'\n', E'\n  '), E'\n' ORDER BY item.ordinality), '')
			INTO result
			FROM jsonb_array_elements(coalesce(block -> 'items', '[]'::jsonb)) WITH ORDINALITY AS item(value, ordinality);
			RETURN result;
		WHEN 'orderedList' THEN
			SELECT coalesce(string_agg(item.ordinality::text || '. ' || replace(coalesce((
				SELECT string_agg(yfp_rich_inline_markdown(child.value), '' ORDER BY child.ordinality)
				FROM jsonb_array_elements(item.value) WITH ORDINALITY AS child(value, ordinality)
			), ''), E'\n', E'\n' || repeat(' ', char_length(item.ordinality::text) + 2)), E'\n' ORDER BY item.ordinality), '')
			INTO result
			FROM jsonb_array_elements(coalesce(block -> 'items', '[]'::jsonb)) WITH ORDINALITY AS item(value, ordinality);
			RETURN result;
		WHEN 'quote' THEN
			SELECT coalesce(string_agg(yfp_rich_inline_markdown(child.value), '' ORDER BY child.ordinality), '')
			INTO result
			FROM jsonb_array_elements(coalesce(block -> 'children', '[]'::jsonb)) WITH ORDINALITY AS child(value, ordinality);
			RETURN '> ' || replace(result, E'\n', E'\n> ');
		WHEN 'codeBlock' THEN RETURN yfp_rich_code_markdown(block);
		ELSE RETURN '';
	END CASE;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION yfp_rich_content_markdown(content jsonb) RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
	markdown text := '';
	block jsonb;
	first_block boolean := true;
BEGIN
	FOR block IN SELECT value FROM jsonb_array_elements(coalesce(content -> 'blocks', '[]'::jsonb)) LOOP
		IF NOT first_block THEN markdown := markdown || E'\n\n'; END IF;
		markdown := markdown || yfp_rich_block_markdown(block);
		first_block := false;
	END LOOP;
	RETURN jsonb_build_object('version', 2, 'markdown', markdown);
END;
$$;
--> statement-breakpoint
CREATE FUNCTION yfp_markdown_content_hash(content jsonb) RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
	SELECT encode(sha256(convert_to(format('{"version":2,"markdown":%s}', to_json(content ->> 'markdown')::text), 'UTF8')), 'hex')
$$;
--> statement-breakpoint
WITH converted AS (
	SELECT id, yfp_rich_content_markdown(content) AS content
	FROM "thread_comments"
	WHERE content ->> 'version' = '1'
)
UPDATE "thread_comments" AS comment
SET "content" = converted.content,
	"content_hash" = yfp_markdown_content_hash(converted.content)
FROM converted
WHERE comment.id = converted.id;
--> statement-breakpoint
WITH converted AS (
	SELECT id, yfp_rich_content_markdown(content) AS content
	FROM "thread_comment_revisions"
	WHERE content ->> 'version' = '1'
)
UPDATE "thread_comment_revisions" AS revision
SET "content" = converted.content
FROM converted
WHERE revision.id = converted.id;
--> statement-breakpoint
DROP FUNCTION yfp_markdown_content_hash(jsonb);
--> statement-breakpoint
DROP FUNCTION yfp_rich_content_markdown(jsonb);
--> statement-breakpoint
DROP FUNCTION yfp_rich_block_markdown(jsonb);
--> statement-breakpoint
DROP FUNCTION yfp_rich_code_markdown(jsonb);
--> statement-breakpoint
DROP FUNCTION yfp_rich_inline_markdown(jsonb);
--> statement-breakpoint
DROP FUNCTION yfp_markdown_resource(text, text, text);
--> statement-breakpoint
DROP FUNCTION yfp_markdown_escape(text);
