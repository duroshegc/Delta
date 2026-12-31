import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/network_photo.dart';
import '../../../shared/widgets/primary_button.dart';
import '../discovery_provider.dart';

/// Asks what to say about [photo]. Null when they close it without sending.
Future<PhotoComment?> writePhotoComment(
  BuildContext context,
  DiscoveryCard card,
  DiscoveryPhoto photo,
) =>
    showModalBottomSheet<PhotoComment>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      useRootNavigator: true,
      showDragHandle: true,
      backgroundColor: AppColors.sheet,
      builder: (_) => _CommentBox(card: card, photo: photo),
    );

class _CommentBox extends ConsumerStatefulWidget {
  const _CommentBox({required this.card, required this.photo});

  final DiscoveryCard card;
  final DiscoveryPhoto photo;

  @override
  ConsumerState<_CommentBox> createState() => _CommentBoxState();
}

class _CommentBoxState extends ConsumerState<_CommentBox> {
  late final _drafts = ref.read(discoveryProvider.notifier).drafts;
  late final _text = TextEditingController(text: _drafts[widget.photo.id]);

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _send() {
    final text = _text.text.trim();
    if (text.isEmpty) return;
    Navigator.pop(context, PhotoComment(photoId: widget.photo.id, text: text));
  }

  @override
  Widget build(BuildContext context) {
    final name = widget.card.displayName;
    return SafeArea(
      top: false,
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          AppSpacing.xl,
          0,
          AppSpacing.xl,
          MediaQuery.viewInsetsOf(context).bottom + AppSpacing.xl,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          spacing: AppSpacing.md,
          children: [
            Row(
              children: [
                ClipRRect(
                  borderRadius: BorderRadius.circular(AppRadius.md),
                  child: SizedBox(width: 72, height: 90, child: NetworkPhoto(widget.photo.url)),
                ),
                const SizedBox(width: AppSpacing.base),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text("Comment on $name's photo", style: AppTypography.h2),
                      const SizedBox(height: AppSpacing.xs),
                      Text(
                        'Only $name can read it. It opens your chat if you match.',
                        style: AppTypography.label.copyWith(color: AppColors.textSecondary),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            TextField(
              controller: _text,
              autofocus: true,
              minLines: 1,
              maxLines: 4,
              maxLength: PhotoComment.maxLength,
              textCapitalization: TextCapitalization.sentences,
              textInputAction: TextInputAction.send,
              decoration: const InputDecoration(hintText: 'Say something about this photo'),
              onChanged: (text) => _drafts[widget.photo.id] = text,
              onSubmitted: (_) => _send(),
            ),
            ValueListenableBuilder(
              valueListenable: _text,
              builder: (_, value, _) => PrimaryButton(
                title: 'Send with a like',
                iconLeft: Icons.favorite_rounded,
                disabled: value.text.trim().isEmpty,
                onPressed: _send,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// On top of a photo.
class PhotoCommentButton extends StatelessWidget {
  const PhotoCommentButton({super.key, required this.onPressed, this.color = const Color(0x38FFFFFF)});

  final VoidCallback? onPressed;
  final Color color;

  @override
  Widget build(BuildContext context) => IconButton(
        tooltip: 'Comment on this photo',
        onPressed: onPressed,
        style: IconButton.styleFrom(
          backgroundColor: color,
          foregroundColor: AppColors.white,
          disabledForegroundColor: AppColors.white,
        ),
        icon: const Icon(Icons.mode_comment_outlined),
      );
}

/// A photo in a profile, with a button to comment on it unless [onComment] is null.
class CommentablePhoto extends StatelessWidget {
  const CommentablePhoto(this.url, {super.key, this.onComment});

  final String url;
  final VoidCallback? onComment;

  @override
  Widget build(BuildContext context) => Stack(
        fit: StackFit.expand,
        children: [
          NetworkPhoto(url),
          if (onComment != null)
            Positioned(
              right: AppSpacing.md,
              bottom: AppSpacing.md,
              child: PhotoCommentButton(onPressed: onComment, color: const Color(0x99241019)),
            ),
        ],
      );
}

/// What someone wrote about a photo of the member when they liked them.
class ReceivedComment extends StatelessWidget {
  const ReceivedComment(this.comment, {super.key});

  final ({String text, String? photoUrl}) comment;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(AppSpacing.md),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(AppRadius.lg),
          boxShadow: AppShadows.soft,
        ),
        child: Row(
          children: [
            if (comment.photoUrl case final url?) ...[
              ClipRRect(
                borderRadius: BorderRadius.circular(AppRadius.sm),
                child: SizedBox(width: 44, height: 55, child: NetworkPhoto(url)),
              ),
              const SizedBox(width: AppSpacing.md),
            ],
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Liked your photo',
                    style: AppTypography.caption.copyWith(color: AppColors.textSecondary),
                  ),
                  Text(
                    comment.text,
                    maxLines: 4,
                    overflow: TextOverflow.ellipsis,
                    style: AppTypography.bodyMedium.copyWith(color: AppColors.textPrimary),
                  ),
                ],
              ),
            ),
          ],
        ),
      );
}
