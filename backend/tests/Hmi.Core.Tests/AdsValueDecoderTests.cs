using System.Buffers.Binary;
using System.Text;
using System.Text.Json;
using Hmi.Runtime.Ads;

namespace Hmi.Core.Tests;

public sealed class AdsValueDecoderTests
{
    [Fact]
    public void DecodesAllFourteenSupportedAdsPrimitiveAndStringTypesInLittleEndian()
    {
        // 1. BOOL
        var boolTrue = AdsValueDecoder.Decode("BOOL", [0x01]);
        Assert.True(boolTrue.Succeeded);
        Assert.Equal(JsonValueKind.True, boolTrue.Value.ValueKind);
        var boolNonOne = AdsValueDecoder.Decode("BOOL", [0xFF]);
        Assert.True(boolNonOne.Succeeded);
        Assert.True(boolNonOne.Value.GetBoolean());
        var boolFalse = AdsValueDecoder.Decode("BOOL", [0x00]);
        Assert.True(boolFalse.Succeeded);
        Assert.False(boolFalse.Value.GetBoolean());

        // 2. BIT
        var bitTrue = AdsValueDecoder.Decode("BIT", [0x01]);
        Assert.True(bitTrue.Succeeded);
        Assert.True(bitTrue.Value.GetBoolean());

        // 3. SINT
        var sintMin = AdsValueDecoder.Decode("SINT", [0x80]);
        Assert.True(sintMin.Succeeded);
        Assert.Equal(-128, sintMin.Value.GetInt32());
        var sintNeg = AdsValueDecoder.Decode("SINT", [0xFF]);
        Assert.Equal(-1, sintNeg.Value.GetInt32());

        // 4. INT (little-endian)
        var intBuf = new byte[2];
        BinaryPrimitives.WriteInt16LittleEndian(intBuf, -12345);
        var intVal = AdsValueDecoder.Decode("INT", intBuf);
        Assert.True(intVal.Succeeded);
        Assert.Equal(-12345, intVal.Value.GetInt32());

        // 5. USINT
        var usint = AdsValueDecoder.Decode("USINT", [0xFA]);
        Assert.True(usint.Succeeded);
        Assert.Equal(250, usint.Value.GetInt32());

        // 6. UINT
        var uintBuf = new byte[2];
        BinaryPrimitives.WriteUInt16LittleEndian(uintBuf, 0xBEEF);
        var uintVal = AdsValueDecoder.Decode("UINT", uintBuf);
        Assert.True(uintVal.Succeeded);
        Assert.Equal(0xBEEF, uintVal.Value.GetInt32());

        // 7. BYTE
        var byteVal = AdsValueDecoder.Decode("BYTE", [0xA5]);
        Assert.True(byteVal.Succeeded);
        Assert.Equal(0xA5, byteVal.Value.GetInt32());

        // 8. WORD
        var wordBuf = new byte[2];
        BinaryPrimitives.WriteUInt16LittleEndian(wordBuf, 0x1234);
        var wordVal = AdsValueDecoder.Decode("WORD", wordBuf);
        Assert.True(wordVal.Succeeded);
        Assert.Equal(0x1234, wordVal.Value.GetInt32());

        // 9. DINT
        var dintBuf = new byte[4];
        BinaryPrimitives.WriteInt32LittleEndian(dintBuf, -1_234_567_890);
        var dintVal = AdsValueDecoder.Decode("DINT", dintBuf);
        Assert.True(dintVal.Succeeded);
        Assert.Equal(-1_234_567_890, dintVal.Value.GetInt32());

        // 10. UDINT
        var udintBuf = new byte[4];
        BinaryPrimitives.WriteUInt32LittleEndian(udintBuf, 3_500_000_000u);
        var udintVal = AdsValueDecoder.Decode("UDINT", udintBuf);
        Assert.True(udintVal.Succeeded);
        Assert.Equal(3_500_000_000u, udintVal.Value.GetUInt32());

        // 11. DWORD
        var dwordBuf = new byte[4];
        BinaryPrimitives.WriteUInt32LittleEndian(dwordBuf, 0xDEADBEEFu);
        var dwordVal = AdsValueDecoder.Decode("DWORD", dwordBuf);
        Assert.True(dwordVal.Succeeded);
        Assert.Equal(0xDEADBEEFu, dwordVal.Value.GetUInt32());

        // 12. REAL
        var realBuf = new byte[4];
        BinaryPrimitives.WriteSingleLittleEndian(realBuf, -37.25f);
        var realVal = AdsValueDecoder.Decode("REAL", realBuf);
        Assert.True(realVal.Succeeded);
        Assert.Equal(-37.25f, realVal.Value.GetSingle());

        // 13. LREAL
        var lrealBuf = new byte[8];
        BinaryPrimitives.WriteDoubleLittleEndian(lrealBuf, 123456.7890123);
        var lrealVal = AdsValueDecoder.Decode("LREAL", lrealBuf);
        Assert.True(lrealVal.Succeeded);
        Assert.Equal(123456.7890123, lrealVal.Value.GetDouble(), precision: 10);

        // 14. STRING & STRING(N)
        var strBytes = new byte[17];
        Encoding.UTF8.GetBytes("Turbine-01").CopyTo(strBytes, 0);
        strBytes[10] = 0;
        strBytes[11] = (byte)'X'; // Garbage after NUL terminator must be stripped
        var strVal = AdsValueDecoder.Decode("STRING(16)", strBytes);
        Assert.True(strVal.Succeeded);
        Assert.Equal("Turbine-01", strVal.Value.GetString());

        var defaultStr = AdsValueDecoder.Decode("STRING", Encoding.UTF8.GetBytes("OK\0EXTRA"));
        Assert.True(defaultStr.Succeeded);
        Assert.Equal("OK", defaultStr.Value.GetString());
    }

    [Theory]
    [InlineData(float.NaN)]
    [InlineData(float.PositiveInfinity)]
    [InlineData(float.NegativeInfinity)]
    public void RejectsNonFiniteRealValues(float nonFinite)
    {
        var buf = new byte[4];
        BinaryPrimitives.WriteSingleLittleEndian(buf, nonFinite);
        var decoded = AdsValueDecoder.Decode("REAL", buf);

        Assert.False(decoded.Succeeded);
        Assert.Equal("HMI_ADS_NONFINITE_VALUE", decoded.ErrorCode);
        Assert.Equal(JsonValueKind.Null, decoded.Value.ValueKind);
    }

    [Theory]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    [InlineData(double.NegativeInfinity)]
    public void RejectsNonFiniteLrealValues(double nonFinite)
    {
        var buf = new byte[8];
        BinaryPrimitives.WriteDoubleLittleEndian(buf, nonFinite);
        var decoded = AdsValueDecoder.Decode("LREAL", buf);

        Assert.False(decoded.Succeeded);
        Assert.Equal("HMI_ADS_NONFINITE_VALUE", decoded.ErrorCode);
        Assert.Equal(JsonValueKind.Null, decoded.Value.ValueKind);
    }

    [Fact]
    public void StringDecoderTruncatesAtFirstNullAndEnforcesLengthBounds()
    {
        // Leading NUL -> empty string
        var empty = AdsValueDecoder.Decode("STRING(8)", [0x00, (byte)'A', (byte)'B']);
        Assert.True(empty.Succeeded);
        Assert.Equal("", empty.Value.GetString());

        // Missing NUL with maxWireBytes (N+1) truncates to N characters
        var noNull = AdsValueDecoder.Decode("STRING(4)", Encoding.ASCII.GetBytes("ABCDE"));
        Assert.True(noNull.Succeeded);
        Assert.Equal("ABCD", noNull.Value.GetString());

        // Empty span rejected
        var zeroBytes = AdsValueDecoder.Decode("STRING(8)", []);
        Assert.False(zeroBytes.Succeeded);
        Assert.Equal("HMI_ADS_INVALID_LENGTH", zeroBytes.ErrorCode);

        // Exceeding N + 1 bytes rejected
        var tooLong = AdsValueDecoder.Decode("STRING(4)", new byte[6]);
        Assert.False(tooLong.Succeeded);
        Assert.Equal("HMI_ADS_INVALID_LENGTH", tooLong.ErrorCode);

        // STRING with explicit override
        var overridden = AdsValueDecoder.Decode("STRING", Encoding.ASCII.GetBytes("Hi\0ignored"), stringLengthOverride: 10);
        Assert.True(overridden.Succeeded);
        Assert.Equal("Hi", overridden.Value.GetString());

        // Conflicting override on STRING(16) rejected
        var conflict = AdsValueDecoder.Decode("STRING(16)", Encoding.ASCII.GetBytes("Hi\0"), stringLengthOverride: 32);
        Assert.False(conflict.Succeeded);
        Assert.Equal("HMI_ADS_INVALID_STRING_LENGTH", conflict.ErrorCode);

        // Invalid UTF-8 bytes do not throw
        var legacyBytes = AdsValueDecoder.Decode("STRING(8)", [0x41, 0xFF, 0x42, 0x00]);
        Assert.True(legacyBytes.Succeeded);
        Assert.Contains("A", legacyBytes.Value.GetString());
        Assert.Contains("B", legacyBytes.Value.GetString());
    }

    [Theory]
    [InlineData("BOOL", 0)]
    [InlineData("BOOL", 2)]
    [InlineData("INT", 1)]
    [InlineData("INT", 4)]
    [InlineData("DINT", 2)]
    [InlineData("REAL", 8)]
    [InlineData("LREAL", 4)]
    public void RejectsMismatchedFixedWireByteLengths(string rawType, int byteLength)
    {
        var decoded = AdsValueDecoder.Decode(rawType, new byte[byteLength]);
        Assert.False(decoded.Succeeded);
        Assert.Equal("HMI_ADS_INVALID_LENGTH", decoded.ErrorCode);
    }

    [Theory]
    [InlineData("LINT")]
    [InlineData("ULINT")]
    [InlineData("LWORD")]
    [InlineData("STRUCT")]
    [InlineData("TIME")]
    [InlineData("")]
    public void RejectsUnsupportedTypes(string rawType)
    {
        var decoded = AdsValueDecoder.Decode(rawType, new byte[8]);
        Assert.False(decoded.Succeeded);
        Assert.Equal("HMI_ADS_UNSUPPORTED_TYPE", decoded.ErrorCode);
    }

    [Fact]
    public void GetReadByteLengthComputesExactWireSizesAndValidatesOverrides()
    {
        Assert.Equal(1, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("BOOL")));
        Assert.Equal(1, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("BIT")));
        Assert.Equal(1, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("SINT")));
        Assert.Equal(1, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("USINT")));
        Assert.Equal(1, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("BYTE")));
        Assert.Equal(2, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("INT")));
        Assert.Equal(2, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("UINT")));
        Assert.Equal(2, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("WORD")));
        Assert.Equal(4, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("DINT")));
        Assert.Equal(4, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("UDINT")));
        Assert.Equal(4, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("DWORD")));
        Assert.Equal(4, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("REAL")));
        Assert.Equal(8, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("LREAL")));
        Assert.Equal(81, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("STRING")));
        Assert.Equal(33, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("STRING"), 32));
        Assert.Equal(65, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("STRING(64)")));
        Assert.Equal(65, AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("STRING(64)"), 64));

        Assert.Throws<ArgumentException>(() => AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("LINT")));
        Assert.Throws<ArgumentException>(() => AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("REAL"), 16));
        Assert.Throws<ArgumentException>(() => AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("STRING(16)"), 32));
        Assert.Throws<ArgumentOutOfRangeException>(() => AdsValueDecoder.GetReadByteLength(AdsTypeMapper.Map("STRING"), 0));
    }
}
