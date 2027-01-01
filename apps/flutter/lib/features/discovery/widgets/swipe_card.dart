import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../shared/widgets/info_chip.dart';
import '../../../shared/widgets/network_photo.dart';
import '../../profile/profile_models.dart';
import '../../profile/shared_interests.dart';
import '../../../shared/languages.dart';
import '../discovery_provider.dart';
import 'member_profile_sheet.dart';
import 'photo_comment.dart';

class SwipeCard extends ConsumerStatefulWidget {
  const SwipeCard({
    super.key,
    required this.card,
    required this.isTop,
    required this.onSwipe,
    this.onComment,
    this.confirmSuperLike,
    this.externalAction,
    this.onExternalActionConsumed,
  });

  final DiscoveryCard card;
  final bool isTop;
  final ValueChanged<SwipeDirection> onSwipe;

  /// A like with a comment on a photo. Called instead of [onSwipe].
  final ValueChanged<PhotoComment>? onComment;

  /// Asked before a Super Like, which costs delts. The card returns on false.
  final Future<bool> Function()? confirmSuperLike;
  final SwipeDirection? externalAction;
  final VoidCallback? onExternalActionConsumed;

  @override
  ConsumerState<SwipeCard> createState() => _SwipeCardState();
}

class _SwipeCardState extends ConsumerState<SwipeCard> with SingleTickerProviderStateMixin {
  Offset _offset = Offset.zero;
  late AnimationController _anim;
  Offset _startOffset = Offset.zero;
  Offset _targetOffset = Offset.zero;
  SwipeDirection? _pendingDirection;
  int _photo = 0;
  bool _asking = false;
  PhotoComment? _comment;

  @override
  void initState() {
    super.initState();
    _anim = AnimationController(vsync: this, duration: const Duration(milliseconds: 240))
      ..addListener(() {
        setState(() {
          _offset = Offset.lerp(_startOffset, _targetOffset, Curves.easeOut.transform(_anim.value))!;
        });
      })
      ..addStatusListener((status) {
        if (status == AnimationStatus.completed && _pendingDirection != null) {
          final dir = _pendingDirection!;
          _pendingDirection = null;
          final comment = _comment;
          // Back in place, for when it could not be sent and the card returns at once.
          _comment = null;
          _offset = Offset.zero;
          comment == null ? widget.onSwipe(dir) : widget.onComment?.call(comment);
        }
      });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // This card or the next: have every photo ready before the first tap.
    preloadPhotos(context, widget.card.photos.map((photo) => photo.url));
  }

  @override
  void didUpdateWidget(covariant SwipeCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.isTop &&
        widget.externalAction != null &&
        widget.externalAction != oldWidget.externalAction) {
      final dir = widget.externalAction!;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        widget.onExternalActionConsumed?.call();
        _flyOff(dir);
      });
    }
  }

  @override
  void dispose() {
    _anim.dispose();
    super.dispose();
  }

  Future<void> _flyOff(SwipeDirection direction) async {
    if (_pendingDirection != null || _asking) return;
    if (direction == SwipeDirection.superLike && widget.confirmSuperLike != null) {
      _asking = true;
      final sure = await widget.confirmSuperLike!();
      _asking = false;
      if (!mounted) return;
      if (!sure) return _snapBack();
    }
    HapticFeedback.mediumImpact();
    final width = MediaQuery.of(context).size.width;
    _startOffset = _offset;
    _targetOffset = switch (direction) {
      SwipeDirection.pass => Offset(-width * 1.4, 0),
      SwipeDirection.like => Offset(width * 1.4, 0),
      SwipeDirection.superLike => Offset(0, -width * 1.4),
    };
    _pendingDirection = direction;
    _anim.forward(from: 0);
  }

  /// The card leaves with a like, as after a swipe.
  void _send(PhotoComment? comment) {
    if (comment == null || !mounted || _pendingDirection != null) return;
    _comment = comment;
    _flyOff(SwipeDirection.like);
  }

  Future<void> _writeComment() async =>
      _send(await writePhotoComment(context, widget.card, widget.card.photos[_photo]));

  Future<void> _openProfile() async =>
      _send(await showMemberProfile(context, widget.card, fromDeck: widget.onComment != null));

  void _snapBack() {
    _startOffset = _offset;
    _targetOffset = Offset.zero;
    _pendingDirection = null;
    _anim.forward(from: 0);
  }

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.of(context).size.width;
    final threshold = width * 0.28;
    final angle = (_offset.dx / width) * (10 * math.pi / 180);
    final likeOpacity = (_offset.dx / threshold).clamp(0.0, 1.0);
    final passOpacity = (-_offset.dx / threshold).clamp(0.0, 1.0);
    final superOpacity = (-_offset.dy / (threshold * 1.5)).clamp(0.0, 1.0);

    final grad = AppGradients.pickProfileGradient(widget.card.displayName);
    final photos = widget.card.photos;

    return GestureDetector(
      onTapUp: widget.isTop ? _onTap : null,
      onPanUpdate: widget.isTop
          ? (details) {
              setState(() => _offset += details.delta);
            }
          : null,
      onPanEnd: widget.isTop
          ? (_) {
              if (_offset.dx > threshold) {
                _flyOff(SwipeDirection.like);
              } else if (_offset.dx < -threshold) {
                _flyOff(SwipeDirection.pass);
              } else if (_offset.dy < -threshold * 1.5) {
                _flyOff(SwipeDirection.superLike);
              } else {
                _snapBack();
              }
            }
          : null,
      child: Transform.translate(
        offset: _offset,
        child: Transform.rotate(
          angle: angle,
          child: Transform.scale(
            scale: widget.isTop ? 1.0 : 0.95,
            child: Container(
              decoration: BoxDecoration(
                color: AppColors.surface,
                borderRadius: BorderRadius.circular(AppRadius.xl),
                boxShadow: AppShadows.large,
              ),
              clipBehavior: Clip.antiAlias,
              child: Stack(
                fit: StackFit.expand,
                children: [
                  if (photos.isEmpty)
                    _placeholder(grad)
                  else
                    NetworkPhoto(photos[_photo].url, fallback: _placeholder(grad)),
                  const DecoratedBox(
                    decoration: BoxDecoration(
                      gradient: LinearGradient(
                        begin: Alignment.topCenter,
                        end: Alignment.bottomCenter,
                        stops: [0.0, 0.14, 0.5, 1.0],
                        colors: [
                          Color(0x59241019),
                          Colors.transparent,
                          Color(0x0D241019),
                          Color(0xEB241019),
                        ],
                      ),
                    ),
                  ),
                  if (photos.length > 1)
                    Positioned(
                      top: AppSpacing.md,
                      left: AppSpacing.lg,
                      right: AppSpacing.lg,
                      child: Row(
                        spacing: 5,
                        children: [
                          for (var i = 0; i < photos.length; i++)
                            Expanded(
                              child: Container(
                                height: 4,
                                decoration: BoxDecoration(
                                  color: i == _photo
                                      ? AppColors.white
                                      : const Color(0x66FFFFFF),
                                  borderRadius: BorderRadius.circular(AppRadius.full),
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                  Positioned(
                    left: AppSpacing.lg,
                    right: AppSpacing.lg,
                    bottom: AppSpacing.lg,
                    child: _details(),
                  ),
                  if (likeOpacity > 0.01)
                    Positioned(
                      top: 36,
                      right: 24,
                      child: Opacity(
                        opacity: likeOpacity,
                        child: Transform.rotate(
                          angle: -0.2,
                          child: _verdict(Icons.favorite_rounded, AppColors.primary),
                        ),
                      ),
                    ),
                  if (passOpacity > 0.01)
                    Positioned(
                      top: 36,
                      left: 24,
                      child: Opacity(
                        opacity: passOpacity,
                        child: Transform.rotate(
                          angle: 0.2,
                          child: _verdict(Icons.close_rounded, AppColors.inkSoft),
                        ),
                      ),
                    ),
                  if (superOpacity > 0.01)
                    Positioned(
                      top: 100,
                      left: 0,
                      right: 0,
                      child: Center(
                        child: Opacity(
                          opacity: superOpacity,
                          child: _verdict(Icons.star_rounded, AppColors.deltInk),
                        ),
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// Tapping the sides of the photo steps through the photos, like a story.
  void _onTap(TapUpDetails details) {
    final photos = widget.card.photos;
    final width = context.size?.width ?? 0;
    final next = _photo + (details.localPosition.dx < width / 3 ? -1 : 1);
    if (next < 0 || next >= photos.length) return;
    HapticFeedback.selectionClick();
    setState(() => _photo = next);
  }

  Widget _details() {
    final card = widget.card;
    final shared = sharedInterests(ref, card.interests).take(2).toList();
    final km = card.distanceKm;
    final place = [
      if (card.city?.isNotEmpty ?? false) card.city!,
      if (km != null) km < 2 ? 'nearby' : '${km.round()} km away',
    ].join(', ');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (card.pick) ...[
          const InfoChip(
            'Pick of the day',
            icon: Icons.auto_awesome_rounded,
            highlight: true,
            onPhoto: true,
          ),
          const SizedBox(height: AppSpacing.sm),
        ],
        if (card.comment case final comment?) ...[
          ReceivedComment(comment),
          const SizedBox(height: AppSpacing.md),
        ],
        Row(
          children: [
            Expanded(
              child: Row(
                children: [
                  Flexible(
                    child: Text(
                      '${card.displayName}, ${card.age}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTypography.display.copyWith(color: AppColors.white, fontSize: 30),
                    ),
                  ),
                  if (card.verified) ...[
                    const SizedBox(width: AppSpacing.sm),
                    const Icon(
                      Icons.verified,
                      color: AppColors.white,
                      size: 24,
                      semanticLabel: 'Verified',
                    ),
                  ],
                ],
              ),
            ),
            if (widget.onComment != null && card.photos.isNotEmpty) ...[
              PhotoCommentButton(onPressed: widget.isTop ? _writeComment : null),
              const SizedBox(width: AppSpacing.sm),
            ],
            IconButton(
              tooltip: 'View full profile',
              onPressed: widget.isTop ? _openProfile : null,
              style: IconButton.styleFrom(
                backgroundColor: const Color(0x38FFFFFF),
                foregroundColor: AppColors.white,
                disabledForegroundColor: AppColors.white,
              ),
              icon: const Icon(Icons.keyboard_arrow_up),
            ),
          ],
        ),
        if (place.isNotEmpty) ...[
          const SizedBox(height: 2),
          Row(
            children: [
              const Icon(Icons.place_outlined, size: 17, color: AppColors.white),
              const SizedBox(width: 4),
              Text(place, style: AppTypography.body.copyWith(color: AppColors.white)),
            ],
          ),
        ],
        if (card.bio.isNotEmpty) ...[
          const SizedBox(height: AppSpacing.sm),
          Text(
            card.bio,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: AppTypography.body.copyWith(color: const Color(0xEBFFFFFF)),
          ),
        ],
        const SizedBox(height: AppSpacing.md),
        Wrap(
          spacing: 6,
          runSpacing: 6,
          children: [
            if (shared.isNotEmpty)
              InfoChip(
                'You both like ${joinNaturally(shared)}',
                icon: Icons.favorite_rounded,
                highlight: true,
                onPhoto: true,
              ),
            // Only worth a mention here if it may get in the way.
            if (canTalk(ref, card.languages) == false)
              InfoChip(
                'Speaks ${joinNaturally([for (final code in card.languages.take(2)) languageName(code)])}',
                icon: Icons.translate_rounded,
                onPhoto: true,
              ),
            if (card.intent != null)
              InfoChip(
                intentLabels[card.intent] ?? card.intent!,
                icon: Icons.search_rounded,
                onPhoto: true,
              ),
            for (final interest in card.interests.where((i) => !shared.contains(i)).take(2))
              InfoChip(interest, onPhoto: true),
          ],
        ),
      ],
    );
  }

  Widget _placeholder(List<Color> grad) {
    final initial = widget.card.displayName.trim().isEmpty
        ? '?'
        : widget.card.displayName.trim()[0].toUpperCase();
    return Container(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: grad,
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
      ),
      alignment: Alignment.center,
      child: Text(
        initial,
        style: const TextStyle(
          fontSize: 140,
          fontWeight: FontWeight.w800,
          color: Color(0x73FFFFFF),
        ),
      ),
    );
  }

  /// What letting go now would do.
  Widget _verdict(IconData icon, Color color) {
    return Container(
      width: 84,
      height: 84,
      decoration: BoxDecoration(
        color: AppColors.white,
        shape: BoxShape.circle,
        boxShadow: AppShadows.medium,
      ),
      child: Icon(icon, color: color, size: 48),
    );
  }
}
