import 'dart:ui';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/utils/formatters.dart';
import '../../../shared/widgets/network_photo.dart';
import '../../live_match/ongoing_call.dart';
import '../matches_provider.dart';
import '../voice.dart';

/// What someone wrote or sent, with what it answers and the reactions to it.
class MessageBubble extends StatelessWidget {
  const MessageBubble(
    this.message, {
    super.key,
    required this.theirName,
    required this.startsGroup,
    this.onOptions,
    this.onLike,
  });

  final ChatMessage message;
  final String theirName;
  final bool startsGroup;
  final VoidCallback? onOptions;
  final VoidCallback? onLike;

  @override
  Widget build(BuildContext context) {
    const round = Radius.circular(AppRadius.lg);
    const flat = Radius.circular(AppRadius.xs);
    final mine = message.isMine;
    final color = mine ? AppColors.white : AppColors.textPrimary;
    final reactions = message.reactions.values;

    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: Padding(
        padding: EdgeInsets.only(top: startsGroup ? AppSpacing.sm : 3),
        child: Column(
          crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start,
          children: [
            Semantics(
              onLongPressHint: onOptions == null ? null : 'React, reply and more',
              child: GestureDetector(
                onLongPress: onOptions == null
                    ? null
                    : () {
                        HapticFeedback.mediumImpact();
                        onOptions!();
                      },
                onDoubleTap: onLike,
                child: Container(
                  clipBehavior: Clip.antiAlias,
                  constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.78),
                  decoration: BoxDecoration(
                    color: message.deleted
                        ? AppColors.surface2
                        : mine
                            ? AppColors.primary
                            : AppColors.surface,
                    borderRadius: BorderRadius.only(
                      topLeft: round,
                      topRight: round,
                      bottomLeft: mine ? round : flat,
                      bottomRight: mine ? flat : round,
                    ),
                    boxShadow: mine || message.deleted ? null : AppShadows.soft,
                  ),
                  child: message.deleted
                      ? _text('Message deleted', AppColors.textSecondary)
                      : IntrinsicWidth(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              if (message.replyTo case final quote?)
                                Padding(
                                  padding: const EdgeInsets.fromLTRB(10, 10, 10, 0),
                                  child: QuoteLine(
                                    name: quote.isMine ? 'You' : theirName,
                                    text: quote.text,
                                    color: color,
                                  ),
                                ),
                              if (message.aboutPhotoUrl case final url?)
                                Padding(
                                  padding: const EdgeInsets.fromLTRB(10, 10, 14, 0),
                                  child: Row(
                                    children: [
                                      ClipRRect(
                                        borderRadius: BorderRadius.circular(AppRadius.sm),
                                        child: SizedBox(width: 54, height: 68, child: NetworkPhoto(url)),
                                      ),
                                      const SizedBox(width: AppSpacing.md),
                                      Flexible(
                                        child: Text(
                                          mine ? "About $theirName's photo" : 'About your photo',
                                          style: AppTypography.label.copyWith(color: color),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              for (final media in message.media)
                                media.isVoice
                                    ? VoiceNote(media, color: color)
                                    : ChatPhoto(media, covered: !mine),
                              if (message.text.isNotEmpty) _text(message.text, color),
                            ],
                          ),
                        ),
                ),
              ),
            ),
            if (reactions.isNotEmpty)
              Transform.translate(
                offset: const Offset(0, -6),
                child: Semantics(
                  label: 'Reactions: ${reactions.join(' ')}',
                  excludeSemantics: true,
                  child: Container(
                    margin: const EdgeInsets.symmetric(horizontal: AppSpacing.sm),
                    padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                    decoration: BoxDecoration(
                      color: AppColors.sheet,
                      borderRadius: BorderRadius.circular(AppRadius.full),
                      border: Border.all(color: AppColors.surface3),
                    ),
                    // Two people, so the same emoji twice says it best.
                    child: Text(reactions.join(' '), style: const TextStyle(fontSize: 14)),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _text(String text, Color color) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 10),
        child: Text(text, style: AppTypography.body.copyWith(height: 1.4, color: color)),
      );
}

/// One line of the message that is being answered.
class QuoteLine extends StatelessWidget {
  const QuoteLine({super.key, required this.name, required this.text, required this.color});

  final String name;
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.only(left: 9),
      decoration: BoxDecoration(border: Border(left: BorderSide(color: color, width: 3))),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            name,
            style: AppTypography.caption.copyWith(color: color, fontWeight: FontWeight.w700),
          ),
          Text(
            text,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: AppTypography.label.copyWith(color: color),
          ),
        ],
      ),
    );
  }
}

/// The photos that were uncovered since the app started.
final uncoveredPhotosProvider =
    NotifierProvider<UncoveredPhotos, Set<String>>(UncoveredPhotos.new);

class UncoveredPhotos extends Notifier<Set<String>> {
  @override
  Set<String> build() => const {};

  void add(String id) => state = {...state, id};
}

/// A photo in a chat. What others send stays [covered] until a tap, so that
/// nobody has to see what they did not ask for.
class ChatPhoto extends ConsumerWidget {
  const ChatPhoto(this.media, {super.key, required this.covered});

  final ChatMedia media;
  final bool covered;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final width = MediaQuery.sizeOf(context).width * 0.62;
    if (media.url.isEmpty) {
      return SizedBox(
        width: width,
        child: Padding(
          padding: const EdgeInsets.all(AppSpacing.base),
          child: Text(
            'This photo was removed',
            style: AppTypography.body.copyWith(
              color: covered ? AppColors.textSecondary : AppColors.white,
            ),
          ),
        ),
      );
    }
    final hidden = covered && !ref.watch(uncoveredPhotosProvider).contains(media.id);
    return Semantics(
      button: true,
      label: hidden ? 'Hidden photo. Show it' : 'Photo. Open it',
      excludeSemantics: true,
      child: GestureDetector(
        onTap: () => hidden
            ? ref.read(uncoveredPhotosProvider.notifier).add(media.id)
            : _open(context),
        child: SizedBox(
          width: width,
          height: width / media.aspectRatio.clamp(0.7, 1.6),
          child: Stack(
            fit: StackFit.expand,
            children: [
              if (hidden)
                ClipRect(
                  child: ImageFiltered(
                    imageFilter: ImageFilter.blur(sigmaX: 30, sigmaY: 30),
                    child: NetworkPhoto(media.url),
                  ),
                )
              else
                NetworkPhoto(media.url),
              if (hidden)
                ColoredBox(
                  color: const Color(0x66241019),
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      const Icon(Icons.visibility_off_outlined, color: AppColors.white),
                      const SizedBox(height: AppSpacing.xs),
                      Text(
                        'Tap to see photo',
                        style: AppTypography.label.copyWith(color: AppColors.white),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  void _open(BuildContext context) {
    showDialog<void>(
      context: context,
      builder: (context) => Dialog.fullscreen(
        backgroundColor: Colors.black,
        child: Stack(
          fit: StackFit.expand,
          children: [
            InteractiveViewer(
              maxScale: 5,
              child: Image.network(
                media.url,
                semanticLabel: 'Photo',
                errorBuilder: (_, _, _) => const Center(
                  child: Icon(Icons.broken_image_outlined, color: AppColors.white, size: 40),
                ),
              ),
            ),
            SafeArea(
              child: Align(
                alignment: Alignment.topRight,
                child: IconButton(
                  tooltip: 'Close',
                  onPressed: () => Navigator.pop(context),
                  style: IconButton.styleFrom(backgroundColor: const Color(0x66000000)),
                  icon: const Icon(Icons.close, color: AppColors.white),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class VoiceNote extends ConsumerWidget {
  const VoiceNote(this.media, {super.key, required this.color});

  final ChatMedia media;
  final Color color;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (media.url.isEmpty) {
      return Padding(
        padding: const EdgeInsets.all(AppSpacing.base),
        child: Text(
          'This voice message was removed',
          style: AppTypography.body.copyWith(color: color),
        ),
      );
    }
    final playback = ref.watch(voicePlayerProvider);
    final current = playback.mediaId == media.id;
    final playing = current && playback.playing;
    final position = current ? playback.position : Duration.zero;
    final length = media.duration.inMilliseconds;
    return Padding(
      padding: const EdgeInsets.fromLTRB(6, 4, 15, 4),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          IconButton(
            tooltip: playing ? 'Pause' : 'Play voice message',
            onPressed: () async {
              // On an iPhone it would take the sound away from the call.
              if (busyWithCall(context, ref)) return;
              try {
                await ref.read(voicePlayerProvider.notifier).toggle(media);
              } catch (_) {
                if (!context.mounted) return;
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(content: Text('Could not play this voice message')),
                );
              }
            },
            icon: Icon(
              playing ? Icons.pause_rounded : Icons.play_arrow_rounded,
              color: color,
              size: 30,
            ),
          ),
          SizedBox(
            width: 110,
            child: ExcludeSemantics(
              child: LinearProgressIndicator(
                value: length == 0 ? 0 : (position.inMilliseconds / length).clamp(0, 1).toDouble(),
                minHeight: 4,
                borderRadius: BorderRadius.circular(AppRadius.full),
                color: color,
                backgroundColor: color.withValues(alpha: 0.3),
              ),
            ),
          ),
          const SizedBox(width: AppSpacing.md),
          Text(
            formatElapsed(((current ? position : media.duration).inMilliseconds / 1000).round()),
            style: AppTypography.caption.copyWith(color: color),
          ),
        ],
      ),
    );
  }
}

enum MessageAction { reply, copy, unsend }

/// What to do with a message: an emoji to put on it, or a [MessageAction].
Future<Object?> showMessageOptions(
  BuildContext context,
  ChatMessage message, {
  required String? myReaction,
}) {
  return showModalBottomSheet<Object>(
    context: context,
    backgroundColor: AppColors.sheet,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (context) {
      Widget action(MessageAction action, IconData icon, String label, [Color? color]) => ListTile(
            leading: Icon(icon, color: color ?? AppColors.textPrimary),
            title: Text(
              label,
              style: AppTypography.body.copyWith(color: color ?? AppColors.textPrimary),
            ),
            onTap: () => Navigator.pop(context, action),
          );
      return SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: AppSpacing.md),
              child: Row(
                mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                children: [
                  for (final emoji in chatReactions)
                    IconButton(
                      tooltip: emoji == myReaction ? 'Remove $emoji' : 'React with $emoji',
                      isSelected: emoji == myReaction,
                      style: IconButton.styleFrom(
                        fixedSize: const Size.square(48),
                        backgroundColor:
                            emoji == myReaction ? AppColors.primaryGlow : Colors.transparent,
                      ),
                      onPressed: () => Navigator.pop(context, emoji),
                      icon: Text(emoji, style: const TextStyle(fontSize: 26)),
                    ),
                ],
              ),
            ),
            const SizedBox(height: AppSpacing.sm),
            action(MessageAction.reply, Icons.reply_rounded, 'Reply'),
            if (message.text.isNotEmpty)
              action(MessageAction.copy, Icons.copy_rounded, 'Copy text'),
            if (message.isMine)
              action(MessageAction.unsend, Icons.undo_rounded, 'Unsend', AppColors.danger),
            const SizedBox(height: AppSpacing.sm),
          ],
        ),
      );
    },
  );
}
