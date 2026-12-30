import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/theme/app_spacing.dart';
import '../../../core/theme/app_typography.dart';
import '../../../core/utils/formatters.dart';
import '../../../shared/widgets/avatar.dart';
import '../../../shared/widgets/empty_state.dart';
import '../../../shared/widgets/screen_backdrop.dart';
import '../../../shared/widgets/section_header.dart';
import '../matches_provider.dart';

class MatchesListScreen extends ConsumerStatefulWidget {
  const MatchesListScreen({super.key});

  @override
  ConsumerState<MatchesListScreen> createState() => _MatchesListScreenState();
}

class _MatchesListScreenState extends ConsumerState<MatchesListScreen> {
  @override
  void initState() {
    super.initState();
    Future.microtask(() => ref.read(matchesProvider.notifier).load());
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(matchesProvider);
    final newMatches = state.matches.where((m) => (m.lastMessage ?? '').isEmpty).toList();
    final conversations = state.matches.where((m) => (m.lastMessage ?? '').isNotEmpty).toList();

    return Scaffold(
      extendBodyBehindAppBar: true,
      appBar: AppBar(
        titleSpacing: AppSpacing.xl,
        title: Text('Matches', style: AppTypography.h1),
      ),
      body: ScreenBackdrop(
        underNavBar: true,
        child: state.loading && state.matches.isEmpty
            ? Center(child: CircularProgressIndicator(color: AppColors.primary))
            : state.matches.isEmpty
                ? state.error != null
                    ? EmptyState(
                        icon: Icons.wifi_off_rounded,
                        title: "Couldn't load matches",
                        message: state.error!,
                        actionLabel: 'Try again',
                        onAction: () => ref.read(matchesProvider.notifier).load(),
                      )
                    : EmptyState(
                        icon: Icons.favorite_outline,
                        title: 'No matches yet',
                        message: 'When you and someone else like each other, '
                            'you can start chatting here.',
                        actionLabel: 'Discover people',
                        onAction: () => context.go('/discover'),
                      )
                : RefreshIndicator(
                    color: AppColors.primaryAccent,
                    onRefresh: () => ref.read(matchesProvider.notifier).load(),
                    child: ListView(
                      padding: EdgeInsets.only(
                        top: AppSpacing.md,
                        bottom: AppSpacing.xl + ScreenBackdrop.navBarSpace(context),
                      ),
                      children: [
                        if (newMatches.isNotEmpty) ...[
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl),
                            child: SectionHeader(
                              title: 'New matches',
                              hint: 'Say hi first',
                            ),
                          ),
                          SizedBox(
                            height: 118,
                            child: ListView.separated(
                              padding: const EdgeInsets.symmetric(horizontal: AppSpacing.xl),
                              scrollDirection: Axis.horizontal,
                              itemCount: newMatches.length,
                              separatorBuilder: (_, _) => const SizedBox(width: AppSpacing.md),
                              itemBuilder: (context, index) {
                                final match = newMatches[index];
                                return GestureDetector(
                                  onTap: () => context.push('/matches/chat/${match.matchId}'),
                                  child: SizedBox(
                                    width: 82,
                                    child: Column(
                                      children: [
                                        DeltaAvatar(
                                          name: match.displayName,
                                          uri: match.photoUrl,
                                          size: 68,
                                          ring: true,
                                        ),
                                        const SizedBox(height: AppSpacing.sm),
                                        Text(
                                          match.displayName,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: AppTypography.label.copyWith(
                                            color: AppColors.textPrimary,
                                            fontWeight: FontWeight.w600,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                );
                              },
                            ),
                          ),
                          const SizedBox(height: AppSpacing.lg),
                        ],
                        if (conversations.isNotEmpty)
                          const Padding(
                            padding: EdgeInsets.symmetric(horizontal: AppSpacing.xl),
                            child: SectionHeader(title: 'Conversations'),
                          ),
                        ...conversations.map(
                          (match) => Padding(
                            padding: const EdgeInsets.fromLTRB(
                              AppSpacing.xl,
                              0,
                              AppSpacing.xl,
                              AppSpacing.sm,
                            ),
                            child: InkWell(
                              borderRadius: BorderRadius.circular(AppRadius.lg),
                              onTap: () => context.push('/matches/chat/${match.matchId}'),
                              child: Container(
                                padding: const EdgeInsets.all(AppSpacing.md),
                                decoration: BoxDecoration(
                                  color: AppColors.surface,
                                  borderRadius: BorderRadius.circular(AppRadius.lg),
                                  border: AppShadows.edge,
                                  boxShadow: AppShadows.soft,
                                ),
                                child: Row(
                                  children: [
                                    DeltaAvatar(
                                      name: match.displayName,
                                      uri: match.photoUrl,
                                      size: 56,
                                    ),
                                    const SizedBox(width: AppSpacing.md),
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Row(
                                            children: [
                                              Expanded(
                                                child: Text(
                                                  match.displayName,
                                                  maxLines: 1,
                                                  overflow: TextOverflow.ellipsis,
                                                  style: AppTypography.h3,
                                                ),
                                              ),
                                              Text(
                                                formatRelative(match.lastMessageAt),
                                                style: AppTypography.caption.copyWith(
                                                  color: AppColors.textSecondary,
                                                ),
                                              ),
                                            ],
                                          ),
                                          const SizedBox(height: 2),
                                          Row(
                                            children: [
                                              Expanded(
                                                child: Text(
                                                  state.typing.contains(match.matchId)
                                                      ? 'Writing…'
                                                      : match.lastMessage ?? '',
                                                  maxLines: 1,
                                                  overflow: TextOverflow.ellipsis,
                                                  style: AppTypography.body.copyWith(
                                                    color: match.unread
                                                        ? AppColors.textPrimary
                                                        : AppColors.textSecondary,
                                                    fontWeight: match.unread
                                                        ? FontWeight.w600
                                                        : FontWeight.w400,
                                                  ),
                                                ),
                                              ),
                                              if (match.unread)
                                                Container(
                                                  width: 9,
                                                  height: 9,
                                                  margin: const EdgeInsets.only(left: 8),
                                                  decoration: BoxDecoration(
                                                    color: AppColors.primary,
                                                    shape: BoxShape.circle,
                                                  ),
                                                ),
                                            ],
                                          ),
                                        ],
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
      ),
    );
  }
}
