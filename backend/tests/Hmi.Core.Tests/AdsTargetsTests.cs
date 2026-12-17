using Hmi.Runtime.Ads;

namespace Hmi.Core.Tests;

public sealed class AdsTargetsTests
{
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData(",,,  , ")]
    public void UnsetOrBlankSettingFailsClosed(string? setting)
    {
        var targets = new AdsTargets(setting, localAmsNetId: "5.12.34.56.1.1");
        Assert.False(targets.HasAllowedTargets);
        Assert.False(targets.Allows("local", 851));
        Assert.False(targets.Allows("127.0.0.1.1.1", 851));
        Assert.False(targets.Allows("5.12.34.56.1.1", 851));
        Assert.False(targets.Allows("192.168.10.20.1.1", 851));
    }

    [Fact]
    public void LocalRuleAllowsLocalLoopbackAndInjectedLocalRouterOnlyOnConfiguredPort()
    {
        var targets = new AdsTargets("local:851", localAmsNetId: "5.12.34.56.1.1");

        Assert.True(targets.HasAllowedTargets);
        Assert.True(targets.Allows("local", 851));
        Assert.True(targets.Allows("127.0.0.1.1.1", 851));
        Assert.True(targets.Allows("5.12.34.56.1.1", 851));

        Assert.False(targets.Allows("local", 852));
        Assert.False(targets.Allows("127.0.0.1.1.1", 852));
        Assert.False(targets.Allows("5.12.34.56.1.1", 852));
        Assert.False(targets.Allows("192.168.10.20.1.1", 851));
        Assert.False(targets.Allows("5.12.34.57.1.1", 851));
    }

    [Fact]
    public void LocalRuleWithNullOrInvalidLocalRouterStillAllowsLocalAndLoopbackOnly()
    {
        var withoutRouter = new AdsTargets("local:851", localAmsNetId: null);
        Assert.True(withoutRouter.Allows("local", 851));
        Assert.True(withoutRouter.Allows("127.0.0.1.1.1", 851));
        Assert.False(withoutRouter.Allows("5.12.34.56.1.1", 851));

        var invalidRouter = new AdsTargets("local:851", localAmsNetId: "0.0.0.0.0.0");
        Assert.True(invalidRouter.Allows("local", 851));
        Assert.True(invalidRouter.Allows("127.0.0.1.1.1", 851));
        Assert.False(invalidRouter.Allows("0.0.0.0.0.0", 851));
    }

    [Fact]
    public void ExactTargetRuleMatchesOnlyExactNetIdAndPort()
    {
        var targets = new AdsTargets("192.168.10.20.1.1:851, 10.0.0.5.1.1:852", localAmsNetId: "5.12.34.56.1.1");

        Assert.True(targets.HasAllowedTargets);
        Assert.True(targets.Allows("192.168.10.20.1.1", 851));
        Assert.True(targets.Allows("10.0.0.5.1.1", 852));

        Assert.False(targets.Allows("192.168.10.20.1.1", 852));
        Assert.False(targets.Allows("10.0.0.5.1.1", 851));
        Assert.False(targets.Allows("local", 851));
        Assert.False(targets.Allows("127.0.0.1.1.1", 851));
        Assert.False(targets.Allows("5.12.34.56.1.1", 851));
    }

    [Fact]
    public void ExactLoopbackRuleDoesNotImplicitlyEnableLocalAliasOrRouterNetId()
    {
        var targets = new AdsTargets("127.0.0.1.1.1:851", localAmsNetId: "5.12.34.56.1.1");

        Assert.True(targets.Allows("127.0.0.1.1.1", 851));
        Assert.False(targets.Allows("local", 851));
        Assert.False(targets.Allows("5.12.34.56.1.1", 851));
    }

    [Theory]
    [InlineData("LOCAL:851")]
    [InlineData("Local:851")]
    [InlineData("localhost:851")]
    [InlineData("127.0.0.1:851")]
    [InlineData("127.0.0.1.1:851")]
    [InlineData("127.0.0.1.1.1.1:851")]
    [InlineData("01.0.0.1.1.1:851")]
    [InlineData("127.0.0.01.1.1:851")]
    [InlineData("256.0.0.1.1.1:851")]
    [InlineData("0.0.0.0.0.0:851")]
    [InlineData("255.255.255.255.255.255:851")]
    [InlineData(".1.2.3.4.5:851")]
    [InlineData("1.2.3.4.5.6.:851")]
    [InlineData("1..2.3.4.5:851")]
    [InlineData("127.0.0.1.1.1")]
    [InlineData("127.0.0.1.1.1:0")]
    [InlineData("127.0.0.1.1.1:65536")]
    [InlineData("127.0.0.1.1.1:0851")]
    [InlineData("127.0.0.1.1.1:+851")]
    [InlineData("127.0.0.1.1.1:851:1")]
    [InlineData("*:851")]
    [InlineData("local:*")]
    [InlineData("local : 851")]
    [InlineData("127.0.0.1.1.1/24:851")]
    [InlineData("127.0.0.1.1.1:851\0")]
    public void MalformedAllowlistEntriesAreIgnoredAndNeverGrantAccess(string malformed)
    {
        var targets = new AdsTargets(malformed, localAmsNetId: "5.12.34.56.1.1");
        Assert.False(targets.HasAllowedTargets);
        Assert.False(targets.Allows("local", 851));
        Assert.False(targets.Allows("127.0.0.1.1.1", 851));
        Assert.False(targets.Allows("5.12.34.56.1.1", 851));

        // Malformed entries alongside a valid entry do not break parsing of valid entries.
        var mixed = new AdsTargets($"{malformed}, 192.168.10.20.1.1:851");
        Assert.True(mixed.HasAllowedTargets);
        Assert.True(mixed.Allows("192.168.10.20.1.1", 851));
        Assert.False(mixed.Allows("local", 851));
    }

    [Theory]
    [InlineData(null, 851)]
    [InlineData("", 851)]
    [InlineData("LOCAL", 851)]
    [InlineData("0.0.0.0.0.0", 851)]
    [InlineData("255.255.255.255.255.255", 851)]
    [InlineData("127.0.0.1.1.1", null)]
    [InlineData("127.0.0.1.1.1", 0)]
    [InlineData("127.0.0.1.1.1", 65536)]
    [InlineData("127.0.0.1.1.1", -1)]
    public void ParseEndpointRejectsInvalidInputs(string? netId, int? port)
    {
        Assert.Null(AdsTargets.ParseEndpoint(netId, port));
        Assert.False(new AdsTargets("local:851,127.0.0.1.1.1:851").Allows(netId, port));
    }

    [Fact]
    public void DirectUnparsedEndpointRecordIsStillValidatedStrictly()
    {
        var targets = new AdsTargets("local:851, 192.168.10.20.1.1:851", localAmsNetId: "5.12.34.56.1.1");

        Assert.False(targets.Allows(new AdsEndpoint("LOCAL", 851)));
        Assert.False(targets.Allows(new AdsEndpoint("local", 0)));
        Assert.False(targets.Allows(new AdsEndpoint("0.0.0.0.0.0", 851)));
        Assert.Equal("192.168.10.20.1.1:851", new AdsEndpoint("192.168.10.20.1.1", 851).ToString());
        Assert.Equal("HMI_ADS_TARGETS", AdsTargets.EnvironmentVariableName);
    }
}
